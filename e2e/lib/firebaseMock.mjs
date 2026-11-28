export function makeFakeJwt({
  uid = "e2e-user-1",
  email = "tester@aeropure.example",
  projectId = "aeropure-e2e",
  signInProvider = "password",
  expiresInSec = 3600,
} = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(
    JSON.stringify({ alg: "RS256", typ: "JWT", kid: "e2e-key-1" })
  ).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      iss: `https://securetoken.google.com/${projectId}`,
      aud: projectId,
      auth_time: now,
      user_id: uid,
      sub: uid,
      iat: now,
      exp: now + expiresInSec,
      email,
      email_verified: true,
      firebase: {
        identities: { email: [email] },
        sign_in_provider: signInProvider,
      },
    })
  ).toString("base64url");
  return `${header}.${payload}.e2e-mock-sig`;
}

export async function installFirebaseAuthMock(context, initialOptions = {}) {
  const state = {
    mode: initialOptions.mode || "success",
    uid: initialOptions.uid || "e2e-user-1",
    email: initialOptions.email || "tester@aeropure.example",
    displayName: initialOptions.displayName || "Aeropure Tester",
    projectId: initialOptions.projectId || "aeropure-e2e",
    refreshToken: "e2e-refresh-token",
    lastToken: null,
    calls: {
      recaptchaConfig: 0,
      signInWithPassword: 0,
      signUp: 0,
      lookup: 0,
      token: 0,
    },
    setMode(nextMode) {
      state.mode = nextMode;
    },
    setUser({ uid, email, displayName }) {
      if (uid) state.uid = uid;
      if (email) state.email = email;
      if (displayName) state.displayName = displayName;
    },
  };

  function issueToken() {
    const token = makeFakeJwt({
      uid: state.uid,
      email: state.email,
      projectId: state.projectId,
    });
    state.lastToken = token;
    return token;
  }

  await context.route("**/identitytoolkit.googleapis.com/**", async (route) => {
    const req = route.request();
    const url = req.url();
    let reqBody = {};
    try {
      reqBody = req.postDataJSON() || {};
    } catch {
      reqBody = {};
    }

    if (url.includes("/v2/recaptchaConfig")) {
      state.calls.recaptchaConfig += 1;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          recaptchaKey: "",
          recaptchaEnforcementState: [],
        }),
      });
      return;
    }

    if (url.includes("/v1/accounts:signInWithPassword")) {
      state.calls.signInWithPassword += 1;
      if (state.mode === "invalid-credentials") {
        await route.fulfill({
          status: 400,
          contentType: "application/json",
          body: JSON.stringify({
            error: {
              code: 400,
              message: "INVALID_LOGIN_CREDENTIALS",
              errors: [
                {
                  message: "INVALID_LOGIN_CREDENTIALS",
                  domain: "global",
                  reason: "invalid",
                },
              ],
            },
          }),
        });
        return;
      }
      if (state.mode === "user-disabled") {
        await route.fulfill({
          status: 400,
          contentType: "application/json",
          body: JSON.stringify({
            error: { code: 400, message: "USER_DISABLED" },
          }),
        });
        return;
      }
      const email = reqBody.email || state.email;
      state.email = email;
      const idToken = issueToken();
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          kind: "identitytoolkit#VerifyPasswordResponse",
          localId: state.uid,
          email,
          displayName: state.displayName,
          idToken,
          registered: true,
          refreshToken: state.refreshToken,
          expiresIn: "3600",
        }),
      });
      return;
    }

    if (url.includes("/v1/accounts:signUp")) {
      state.calls.signUp += 1;
      if (state.mode === "email-exists") {
        await route.fulfill({
          status: 400,
          contentType: "application/json",
          body: JSON.stringify({
            error: { code: 400, message: "EMAIL_EXISTS" },
          }),
        });
        return;
      }
      if (state.mode === "weak-password") {
        await route.fulfill({
          status: 400,
          contentType: "application/json",
          body: JSON.stringify({
            error: {
              code: 400,
              message: "WEAK_PASSWORD : Password should be at least 6 characters",
            },
          }),
        });
        return;
      }
      const email = reqBody.email || state.email;
      state.email = email;
      const idToken = issueToken();
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          kind: "identitytoolkit#SignupNewUserResponse",
          localId: state.uid,
          email,
          idToken,
          refreshToken: state.refreshToken,
          expiresIn: "3600",
        }),
      });
      return;
    }

    if (url.includes("/v1/accounts:lookup")) {
      state.calls.lookup += 1;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          kind: "identitytoolkit#GetAccountInfoResponse",
          users: [
            {
              localId: state.uid,
              email: state.email,
              emailVerified: true,
              displayName: state.displayName,
              providerUserInfo: [
                {
                  providerId: "password",
                  federatedId: state.email,
                  email: state.email,
                },
              ],
              createdAt: "1700000000000",
              lastLoginAt: "1700000000000",
            },
          ],
        }),
      });
      return;
    }

    if (url.includes("/v1/projects")) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          projectId: state.projectId,
          authorizedDomains: ["localhost", "127.0.0.1", `${state.projectId}.firebaseapp.com`],
        }),
      });
      return;
    }

    await route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: 404, message: "UNMOCKED_ENDPOINT" } }),
    });
  });

  await context.route("**/securetoken.googleapis.com/v1/token*", async (route) => {
    state.calls.token += 1;
    const idToken = issueToken();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        access_token: idToken,
        expires_in: "3600",
        token_type: "Bearer",
        refresh_token: state.refreshToken,
        id_token: idToken,
        user_id: state.uid,
        project_id: state.projectId,
      }),
    });
  });

  return state;
}

export async function stubGoogleAuthPopupHandler(context) {
  await context.route("**/__/auth/handler*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "text/html; charset=utf-8",
      body: "<!doctype html><html><head><title>Google Sign-In Stub</title></head><body>Auth Handler</body></html>",
    });
  });
  await context.route("**/__/auth/iframe*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "text/html; charset=utf-8",
      body: "<!doctype html><html><head><title>Auth Iframe</title></head><body></body></html>",
    });
  });
}
