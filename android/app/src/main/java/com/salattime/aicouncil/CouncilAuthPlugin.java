package com.salattime.aicouncil;

import com.auth0.android.Auth0;
import com.auth0.android.authentication.AuthenticationException;
import com.auth0.android.authentication.storage.CredentialsManagerException;
import com.auth0.android.authentication.storage.SecureCredentialsManager;
import com.auth0.android.authentication.storage.SharedPreferencesStorage;
import com.auth0.android.callback.Callback;
import com.auth0.android.provider.WebAuthProvider;
import com.auth0.android.result.Credentials;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "CouncilAuth")
public final class CouncilAuthPlugin extends Plugin {
    private static final String REQUIRED_AUDIENCE = "https://ai-council-api.example";
    private static final int MIN_TOKEN_TTL_SECONDS = 120;

    private Auth0 account;
    private SecureCredentialsManager credentialsManager;
    private boolean loginInProgress = false;
    private boolean recoveryCallbacksRegistered = false;

    private String resourceString(String name) {
        int resourceId = getContext().getResources().getIdentifier(
            name,
            "string",
            getContext().getPackageName()
        );
        if (resourceId == 0) {
            return "";
        }
        String value = getContext().getString(resourceId);
        return value == null ? "" : value.trim();
    }

    private boolean hasValidConfiguration() {
        String clientId = resourceString("auth0_client_id");
        String domain = resourceString("auth0_domain");
        String audience = resourceString("auth0_audience");

        return clientId.matches("[A-Za-z0-9_-]{16,256}")
            && domain.endsWith(".auth0.com")
            && !domain.equals("auth0-disabled.invalid")
            && !domain.contains("/")
            && !domain.contains(":")
            && REQUIRED_AUDIENCE.equals(audience);
    }

    private Auth0 getAccount() {
        if (!hasValidConfiguration()) {
            return null;
        }
        if (account == null) {
            account = Auth0.getInstance(
                resourceString("auth0_client_id"),
                resourceString("auth0_domain")
            );
        }
        return account;
    }

    private SecureCredentialsManager getCredentialsManager() {
        if (getAccount() == null) {
            return null;
        }
        if (credentialsManager == null) {
            credentialsManager = new SecureCredentialsManager(
                getContext(),
                account,
                new SharedPreferencesStorage(getContext(), "ai-council-auth0-secure")
            );
        }
        return credentialsManager;
    }

    @Override
    public void load() {
        super.load();
        if (!hasValidConfiguration() || recoveryCallbacksRegistered) {
            return;
        }

        try {
            getCredentialsManager();
            WebAuthProvider.registerCallbacks(
                getActivity(),
                new Callback<Credentials, AuthenticationException>() {
                    @Override
                    public void onSuccess(Credentials credentials) {
                        // Auth0 calls this callback when recovering a completed browser
                        // flow after an Activity/process recreation.
                        persistCredentials(credentials);
                    }

                    @Override
                    public void onFailure(AuthenticationException error) {
                        loginInProgress = false;
                        notifyAuthenticationState(false);
                    }
                },
                new Callback<Void, AuthenticationException>() {
                    @Override
                    public void onSuccess(Void result) {
                        // The app performs local credential logout; no browser cookie
                        // or federation logout is claimed by this callback.
                    }

                    @Override
                    public void onFailure(AuthenticationException error) {
                        // No sensitive provider error details are exposed to JavaScript.
                    }
                }
            );
            recoveryCallbacksRegistered = true;
        } catch (RuntimeException error) {
            // Invalid or absent tenant settings leave this plugin safely disabled.
            account = null;
            credentialsManager = null;
        }
    }

    private boolean persistCredentials(Credentials credentials) {
        if (credentials == null || credentials.getAccessToken() == null
            || credentials.getAccessToken().trim().length() < 16
            || (credentials.getRefreshToken() != null && !credentials.getRefreshToken().trim().isEmpty())) {
            loginInProgress = false;
            notifyAuthenticationState(false);
            return false;
        }

        try {
            SecureCredentialsManager manager = getCredentialsManager();
            if (manager == null) {
                loginInProgress = false;
                notifyAuthenticationState(false);
                return false;
            }
            manager.saveCredentials(credentials);
            loginInProgress = false;
            boolean authenticated = manager.hasValidCredentials((long) MIN_TOKEN_TTL_SECONDS);
            notifyAuthenticationState(authenticated);
            return authenticated;
        } catch (RuntimeException error) {
            loginInProgress = false;
            notifyAuthenticationState(false);
            return false;
        }
    }

    private void notifyAuthenticationState(boolean authenticated) {
        JSObject state = new JSObject();
        state.put("configured", hasValidConfiguration());
        state.put("authenticated", authenticated);
        notifyListeners("authStateChanged", state, true);
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        if (loginInProgress) {
            return;
        }

        boolean authenticated = false;
        if (hasValidConfiguration()) {
            try {
                SecureCredentialsManager manager = getCredentialsManager();
                authenticated = manager != null
                    && manager.hasValidCredentials((long) MIN_TOKEN_TTL_SECONDS);
            } catch (RuntimeException error) {
                authenticated = false;
            }
        }
        // This is a local encrypted-store check only: it performs no network
        // request and does not renew or extend the user's authentication session.
        notifyAuthenticationState(authenticated);
    }

    @PluginMethod
    public void isConfigured(PluginCall call) {
        JSObject result = new JSObject();
        result.put("configured", hasValidConfiguration());
        call.resolve(result);
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        boolean configured = hasValidConfiguration();
        boolean authenticated = false;
        if (configured) {
            try {
                SecureCredentialsManager manager = getCredentialsManager();
                authenticated = manager != null
                    && manager.hasValidCredentials(MIN_TOKEN_TTL_SECONDS);
            } catch (RuntimeException error) {
                authenticated = false;
            }
        }

        JSObject result = new JSObject();
        result.put("configured", configured);
        result.put("authenticated", authenticated);
        call.resolve(result);
    }

    @PluginMethod
    public void login(PluginCall call) {
        if (!hasValidConfiguration()) {
            call.reject("AUTH0_NOT_CONFIGURED");
            return;
        }
        if (loginInProgress) {
            call.reject("AUTH0_LOGIN_IN_PROGRESS");
            return;
        }

        final Auth0 auth0 = getAccount();
        if (auth0 == null) {
            call.reject("AUTH0_NOT_CONFIGURED");
            return;
        }

        loginInProgress = true;
        getBridge().saveCall(call);
        try {
            WebAuthProvider.login(auth0)
                .withAudience(REQUIRED_AUDIENCE)
                .withScope("openid")
                .withScheme("https")
                // The SDK uses Authorization Code + PKCE and the HTTPS App Link
                // callback configured by the merged Auth0 Android manifest.
                // No client secret or offline_access/refresh-token scope is used. Any returned refresh token is rejected before storage.
                .start(getActivity(), new Callback<Credentials, AuthenticationException>() {
                    @Override
                    public void onSuccess(Credentials credentials) {
                        boolean saved = persistCredentials(credentials);
                        if (saved) {
                            JSObject result = new JSObject();
                            result.put("authenticated", true);
                            call.resolve(result);
                        } else {
                            call.reject("AUTH0_SECURE_STORAGE_FAILED");
                        }
                        getBridge().releaseCall(call);
                    }

                    @Override
                    public void onFailure(AuthenticationException error) {
                        loginInProgress = false;
                        call.reject("AUTH0_LOGIN_FAILED");
                        getBridge().releaseCall(call);
                        notifyAuthenticationState(false);
                    }
                });
        } catch (RuntimeException error) {
            loginInProgress = false;
            call.reject("AUTH0_LOGIN_FAILED");
            getBridge().releaseCall(call);
        }
    }

    @PluginMethod
    public void getAccessToken(PluginCall call) {
        if (!hasValidConfiguration()) {
            call.reject("AUTH0_NOT_CONFIGURED");
            return;
        }

        final SecureCredentialsManager manager = getCredentialsManager();
        if (manager == null) {
            call.reject("AUTH0_CREDENTIALS_UNAVAILABLE");
            return;
        }

        try {
            manager.getCredentials(
                null,
                MIN_TOKEN_TTL_SECONDS,
                new Callback<Credentials, CredentialsManagerException>() {
                    @Override
                    public void onSuccess(Credentials credentials) {
                    String token = credentials == null ? null : credentials.getAccessToken();
                    if (token == null || token.trim().length() < 16) {
                        call.reject("AUTH0_TOKEN_UNAVAILABLE");
                        return;
                    }
                    JSObject result = new JSObject();
                    result.put("accessToken", token);
                    call.resolve(result);
                }

                @Override
                public void onFailure(CredentialsManagerException error) {
                    // No token, expired token, missing refresh token, or secure-storage
                    // failure all require an explicit interactive login.
                    call.reject("AUTH0_LOGIN_REQUIRED");
                }
            }
            );
        } catch (RuntimeException error) {
            call.reject("AUTH0_CREDENTIALS_UNAVAILABLE");
        }
    }

    @PluginMethod
    public void logout(PluginCall call) {
        if (hasValidConfiguration()) {
            try {
                SecureCredentialsManager manager = getCredentialsManager();
                if (manager != null) {
                    manager.clearCredentials();
                }
            } catch (RuntimeException error) {
                call.reject("AUTH0_LOCAL_LOGOUT_FAILED");
                return;
            }
        }

        loginInProgress = false;
        notifyAuthenticationState(false);
        JSObject result = new JSObject();
        result.put("authenticated", false);
        result.put("localCredentialsCleared", true);
        result.put("identityProviderBrowserSessionMayRemain", true);
        call.resolve(result);
    }
}
