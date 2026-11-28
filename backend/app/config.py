"""Application configuration loaded strictly from environment variables.

Connects environment settings to auth, rate limiting, AI routing, and upload safety.
"""

from functools import lru_cache
from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Typed application settings; secrets use SecretStr to prevent accidental logging."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # App & CORS
    app_env: str = Field(default="development")
    app_name: str = Field(default="Aeropure API")
    cors_origins: str = Field(default="http://localhost:5173,http://127.0.0.1:5173")

    # Firebase
    firebase_credentials_path: str = Field(default="")
    firebase_credentials_json: SecretStr = Field(default=SecretStr(""))

    # AI Router: Tier 1 Groq -> Tier 2 Gemini -> Tier 3 Ollama
    groq_api_key: SecretStr = Field(default=SecretStr(""))
    groq_base_url: str = Field(default="https://api.groq.com/openai/v1")
    groq_vision_model: str = Field(default="qwen/qwen3.8-27b")
    groq_text_model: str = Field(default="openai/gpt-oss-20b")

    gemini_api_key: SecretStr = Field(default=SecretStr(""))
    gemini_model: str = Field(default="gemini-3.8-flash")

    ollama_base_url: str = Field(default="http://localhost:11434")
    ollama_vision_model: str = Field(default="qwen3.5:4b")
    ollama_text_model: str = Field(default="qwen2.5:7b")

    ai_connect_timeout_sec: float = Field(default=3.0, ge=0.5, le=30.0)
    ai_read_timeout_sec: float = Field(default=25.0, ge=2.0, le=120.0)
    ai_local_read_timeout_sec: float = Field(default=120.0, ge=5.0, le=300.0)

    # Configurable Rate Limiting
    rate_limit_auth_per_min: int = Field(default=10, ge=1, le=200)
    rate_limit_auth_backoff_base_sec: int = Field(default=2, ge=1, le=60)
    rate_limit_auth_backoff_max_sec: int = Field(default=300, ge=10, le=3600)

    rate_limit_ai_per_min: int = Field(default=8, ge=1, le=120)
    rate_limit_ai_per_day: int = Field(default=80, ge=1, le=5000)

    rate_limit_public_per_min: int = Field(default=30, ge=1, le=600)
    rate_limit_user_per_min: int = Field(default=60, ge=1, le=1200)

    # File Upload Safety
    max_upload_bytes: int = Field(default=5_242_880, ge=100_000, le=20_971_520)
    allowed_image_formats: str = Field(default="JPEG,PNG,WEBP")

    # Ground-Station AQI & External Cron (Optional)
    waqi_api_token: SecretStr = Field(default=SecretStr(""))
    openaq_api_key: SecretStr = Field(default=SecretStr(""))
    cron_secret: SecretStr = Field(default=SecretStr(""))

    # Notification Scheduler
    enable_notification_scheduler: bool = Field(default=True)
    scheduler_poll_interval_sec: int = Field(default=60, ge=10, le=3600)

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @property
    def allowed_image_format_set(self) -> set[str]:
        return {f.strip().upper() for f in self.allowed_image_formats.split(",") if f.strip()}


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached application settings instance."""
    return Settings()
