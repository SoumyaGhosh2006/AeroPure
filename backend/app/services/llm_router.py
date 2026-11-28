"""Unified AI Model Router: Groq (Primary) -> Gemini API (Secondary) -> Ollama (Local Fallback).

Enforces strict Pydantic JSON validation and decoupled connect/read timeouts across all tiers.
"""

import asyncio
import base64
import io
import json
import logging
import re
from typing import TypeVar

from google import genai
from google.genai import types
import httpx
from PIL import Image, ImageDraw
from pydantic import BaseModel

from app.config import Settings, get_settings

logger = logging.getLogger(__name__)
T = TypeVar("T", bound=BaseModel)

_FENCE_RE = re.compile(r"^```(?:json)?\s*|\s*```$", re.IGNORECASE)


def _extract_json_text(raw: str) -> str:
    cleaned = _FENCE_RE.sub("", raw.strip()).strip()
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start != -1 and end != -1 and end > start:
        return cleaned[start : end + 1]
    return cleaned


class LLMRouter:
    """Routes structured vision and reasoning requests across Groq, Gemini, and Ollama."""

    def __init__(self, settings: Settings | None = None) -> None:
        self._settings = settings or get_settings()

    def available_providers(self) -> list[str]:
        providers: list[str] = []
        if self._settings.groq_api_key.get_secret_value().strip():
            providers.append("groq")
        if self._settings.gemini_api_key.get_secret_value().strip():
            providers.append("gemini")
        if self._settings.ollama_base_url.strip():
            providers.append("ollama")
        return providers

    async def generate_structured(
        self,
        prompt: str,
        schema_cls: type[T],
        images_bytes: list[tuple[bytes, str]] | None = None,
        system_prompt: str = "You are a precise indoor air quality engineering assistant. Output valid JSON only.",
    ) -> tuple[T, str]:
        """Route all requests: Groq (Primary) -> Gemini (Fallback) -> Ollama (Local Fallback)."""
        has_images = bool(images_bytes)
        errors: list[str] = []

        for provider in ("groq", "gemini", "ollama"):
            if provider == "groq" and self._settings.groq_api_key.get_secret_value().strip():
                try:
                    result = await self._call_groq(prompt, schema_cls, images_bytes, system_prompt, has_images)
                    return result, "groq"
                except Exception as exc:
                    logger.warning("Groq tier failed (%s); trying next provider.", type(exc).__name__)
                    errors.append(f"groq:{type(exc).__name__}")
            elif provider == "gemini" and self._settings.gemini_api_key.get_secret_value().strip():
                try:
                    result = await self._call_gemini(prompt, schema_cls, images_bytes, system_prompt)
                    return result, "gemini"
                except Exception as exc:
                    logger.warning("Gemini tier failed (%s); trying next provider.", type(exc).__name__)
                    errors.append(f"gemini:{type(exc).__name__}")
            elif provider == "ollama" and self._settings.ollama_base_url.strip():
                try:
                    result = await self._call_ollama(prompt, schema_cls, images_bytes, system_prompt, has_images)
                    return result, "ollama"
                except Exception as exc:
                    logger.warning("Ollama tier failed (%s); trying next provider.", type(exc).__name__)
                    errors.append(f"ollama:{type(exc).__name__}")

        raise RuntimeError(f"All AI providers unavailable ({', '.join(errors) or 'no keys configured'}).")

    def _timeout(self, read_sec: float | None = None) -> httpx.Timeout:
        return httpx.Timeout(
            connect=self._settings.ai_connect_timeout_sec,
            read=read_sec if read_sec is not None else self._settings.ai_read_timeout_sec,
            write=15.0,
            pool=5.0,
        )

    async def _call_groq(
        self,
        prompt: str,
        schema_cls: type[T],
        images_bytes: list[tuple[bytes, str]] | None,
        system_prompt: str,
        has_images: bool,
    ) -> T:
        s = self._settings
        api_key = s.groq_api_key.get_secret_value().strip()
        model = s.groq_vision_model if has_images else s.groq_text_model

        user_content: str | list[dict] = prompt
        if has_images and images_bytes:
            # Groq vision cap is 3 images; combine 4 wall photos into one labeled 2x2 sheet
            if len(images_bytes) > 3:
                tiles = [Image.open(io.BytesIO(d)).convert("RGB").resize((640, 480)) for d, _ in images_bytes[:4]]
                sheet = Image.new("RGB", (1280, 960), (246, 245, 240))
                draw = ImageDraw.Draw(sheet)
                labels = ["1: NORTH", "2: EAST", "3: SOUTH", "4: WEST"]
                positions = [(0, 0), (640, 0), (0, 480), (640, 480)]
                for tile, (px, py), lbl in zip(tiles, positions, labels):
                    sheet.paste(tile, (px, py))
                    draw.rectangle([px + 8, py + 8, px + 116, py + 32], fill=(23, 34, 30))
                    draw.text((px + 14, py + 14), lbl, fill=(255, 255, 255))
                buf = io.BytesIO()
                sheet.save(buf, format="JPEG", quality=85)
                selected = [(buf.getvalue(), "image/jpeg")]
            else:
                selected = images_bytes
            parts: list[dict] = [{"type": "text", "text": prompt}]
            for img_data, mime in selected:
                b64 = base64.b64encode(img_data).decode("ascii")
                parts.append({"type": "image_url", "image_url": {"url": f"data:{mime};base64,{b64}"}})
            user_content = parts

        payload = {
            "model": model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_content},
            ],
            "temperature": 0.2,
            "response_format": {
                "type": "json_schema",
                "json_schema": {
                    "name": schema_cls.__name__,
                    "strict": False,
                    "schema": schema_cls.model_json_schema(),
                },
            },
        }
        # Disable raw reasoning tags when requesting JSON from GPT-OSS/reasoning models on Groq
        if "gpt-oss" in model:
            payload["include_reasoning"] = False

        headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
        async with httpx.AsyncClient(timeout=self._timeout()) as client:
            resp = await client.post(f"{s.groq_base_url.rstrip('/')}/chat/completions", json=payload, headers=headers)
            resp.raise_for_status()
            content = resp.json()["choices"][0]["message"]["content"]
            return schema_cls.model_validate_json(_extract_json_text(content))

    async def _call_gemini(
        self,
        prompt: str,
        schema_cls: type[T],
        images_bytes: list[tuple[bytes, str]] | None,
        system_prompt: str,
    ) -> T:
        s = self._settings
        api_key = s.gemini_api_key.get_secret_value().strip()

        def _sync_call() -> str:
            client = genai.Client(api_key=api_key)
            contents: list = [prompt]
            if images_bytes:
                for img_data, mime in images_bytes[:10]:
                    contents.append(types.Part.from_bytes(data=img_data, mime_type=mime))
            resp = client.models.generate_content(
                model=s.gemini_model,
                contents=contents,
                config=types.GenerateContentConfig(
                    system_instruction=system_prompt,
                    temperature=0.2,
                    response_mime_type="application/json",
                    response_json_schema=schema_cls.model_json_schema(),
                ),
            )
            return resp.text or ""

        raw_text = await asyncio.to_thread(_sync_call)
        return schema_cls.model_validate_json(_extract_json_text(raw_text))

    async def _call_ollama(
        self,
        prompt: str,
        schema_cls: type[T],
        images_bytes: list[tuple[bytes, str]] | None,
        system_prompt: str,
        has_images: bool,
    ) -> T:
        s = self._settings
        model = s.ollama_vision_model if has_images else s.ollama_text_model
        schema_hint = json.dumps(schema_cls.model_json_schema())

        user_msg: dict = {
            "role": "user",
            "content": f"{prompt}\n\nRespond ONLY with JSON matching this schema:\n{schema_hint}",
        }
        if has_images and images_bytes:
            user_msg["images"] = [base64.b64encode(data).decode("ascii") for data, _ in images_bytes[:10]]

        payload: dict = {
            "model": model,
            "messages": [{"role": "system", "content": system_prompt}, user_msg],
            "stream": False,
            "format": "json",
            "options": {"temperature": 0.2},
        }
        if any(tag in model.lower() for tag in ("qwen3", "gemma4")):
            payload["think"] = False

        async with httpx.AsyncClient(timeout=self._timeout(s.ai_local_read_timeout_sec)) as client:
            resp = await client.post(f"{s.ollama_base_url.rstrip('/')}/api/chat", json=payload)
            resp.raise_for_status()
            content = resp.json()["message"]["content"]
            return schema_cls.model_validate_json(_extract_json_text(content))


llm_router = LLMRouter()
