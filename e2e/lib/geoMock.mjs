export async function grantNativeGeolocation(
  context,
  { origin, latitude = 12.9716, longitude = 77.5946, accuracy = 15 }
) {
  await context.grantPermissions(["geolocation"], origin ? { origin } : undefined);
  await context.setGeolocation({ latitude, longitude, accuracy });
}

export async function installGeoQueueMock(page, initialSteps = []) {
  await page.addInitScript((steps) => {
    const queue = Array.isArray(steps) ? [...steps] : [];
    const history = [];

    function makeGeoError(step) {
      const code = step.code || 1;
      const defaultMsg =
        code === 1
          ? "User denied Geolocation"
          : code === 2
            ? "Position unavailable"
            : "Timeout expired";
      return {
        code,
        message: step.message || defaultMsg,
        PERMISSION_DENIED: 1,
        POSITION_UNAVAILABLE: 2,
        TIMEOUT: 3,
      };
    }

    function applyMissing() {
      Object.defineProperty(navigator, "geolocation", {
        configurable: true,
        get: () => undefined,
      });
    }

    function applyMock() {
      const geoImpl = {
        getCurrentPosition(successCb, errorCb) {
          const step = queue.length > 0 ? queue.shift() : { type: "error", code: 2 };
          history.push(step);
          queueMicrotask(() => {
            if (step.type === "success") {
              successCb({
                coords: {
                  latitude: step.coords?.latitude ?? 12.9716,
                  longitude: step.coords?.longitude ?? 77.5946,
                  accuracy: step.coords?.accuracy ?? 15,
                  altitude: null,
                  altitudeAccuracy: null,
                  heading: null,
                  speed: null,
                },
                timestamp: Date.now(),
              });
            } else if (typeof errorCb === "function") {
              errorCb(makeGeoError(step));
            }
          });
        },
        watchPosition() {
          return 1;
        },
        clearWatch() {},
      };

      Object.defineProperty(navigator, "geolocation", {
        configurable: true,
        get: () => geoImpl,
      });
    }

    window.__e2eGeo = {
      push(step) {
        queue.push(step);
      },
      setSteps(nextSteps) {
        queue.length = 0;
        for (const s of nextSteps) queue.push(s);
        if (queue[0]?.type === "missing") {
          applyMissing();
        } else {
          applyMock();
        }
      },
      getHistory() {
        return [...history];
      },
    };

    if (queue[0]?.type === "missing") {
      applyMissing();
    } else {
      applyMock();
    }
  }, initialSteps);
}
