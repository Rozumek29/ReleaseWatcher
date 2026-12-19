import { HttpClient } from '@angular/common/http';
import { Injectable, InjectionToken, computed, inject, signal } from '@angular/core';
import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { firstValueFrom } from 'rxjs';
import {
  AccountUpdate,
  ApiTokenInfo,
  AuthState,
  CreatedApiToken,
  NewApiToken,
  OidcSettings,
  OidcSettingsUpdate,
  PasskeyInfo,
  SessionInfo,
} from './models';

type AuthenticationOptions = Parameters<typeof startAuthentication>[0]['optionsJSON'];
type RegistrationOptions = Parameters<typeof startRegistration>[0]['optionsJSON'];

/** Browser WebAuthn calls – a token so tests can replace the authenticator. */
export interface WebAuthnClient {
  /** Passkeys need a secure context (HTTPS with a host name, or localhost) and WebAuthn support. */
  supported(): boolean;
  authenticate(options: AuthenticationOptions): Promise<unknown>;
  register(options: RegistrationOptions): Promise<unknown>;
}

export const WEBAUTHN = new InjectionToken<WebAuthnClient>('WEBAUTHN', {
  providedIn: 'root',
  factory: () => ({
    supported: () =>
      typeof window !== 'undefined' && window.isSecureContext && 'PublicKeyCredential' in window,
    authenticate: (optionsJSON) => startAuthentication({ optionsJSON }),
    register: (optionsJSON) => startRegistration({ optionsJSON }),
  }),
});

/** Leaves the app for another site (the single sign-on provider) – a token so tests can catch it. */
export const OPEN_EXTERNAL = new InjectionToken<(url: string) => void>('OPEN_EXTERNAL', {
  providedIn: 'root',
  factory: () => (url) => window.location.assign(url),
});

const SIGNED_OUT: AuthState = {
  setupRequired: false,
  authenticated: false,
  username: null,
  hasPasskeys: false,
  passwordLogin: true,
  oidcLogin: null,
};

/** Login state and all /api/auth calls. */
@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly http = inject(HttpClient);
  private readonly webauthn = inject(WEBAUTHN);
  private readonly openExternal = inject(OPEN_EXTERNAL);
  private readonly baseUrl = '/api/auth';
  private loading: Promise<AuthState> | null = null;
  /** Set by an explicit sign-out, so the login screen does not open the passkey prompt right away. */
  private signedOutByUser = false;

  /** Null until the first load. */
  readonly state = signal<AuthState | null>(null);
  readonly authenticated = computed(() => this.state()?.authenticated ?? false);
  readonly username = computed(() => this.state()?.username ?? null);

  get passkeysSupported(): boolean {
    return this.webauthn.supported();
  }

  /** Fetches the state from the server (concurrent callers share one request). */
  load(): Promise<AuthState> {
    this.loading ??= firstValueFrom(this.http.get<AuthState>(`${this.baseUrl}/state`))
      .catch(() => SIGNED_OUT)
      .then((state) => {
        this.state.set(state);
        return state;
      })
      .finally(() => (this.loading = null));
    return this.loading;
  }

  /** The known state, loading it first if needed (route guards). */
  async ensureLoaded(): Promise<AuthState> {
    return this.state() ?? this.load();
  }

  /** Called when the API answers 401: the session ended (expired, signed out elsewhere, password changed). */
  markSignedOut(): void {
    const state = this.state();
    this.state.set({ ...(state ?? SIGNED_OUT), authenticated: false, username: null });
  }

  async setup(code: string, username: string, password: string): Promise<void> {
    this.state.set(
      await firstValueFrom(
        this.http.post<AuthState>(`${this.baseUrl}/setup`, { code, username, password }),
      ),
    );
  }

  async login(username: string, password: string): Promise<void> {
    this.state.set(
      await firstValueFrom(
        this.http.post<AuthState>(`${this.baseUrl}/login`, { username, password }),
      ),
    );
  }

  /** Signs in with a discoverable passkey (no user name needed). */
  async loginWithPasskey(): Promise<void> {
    const { challengeId, options } = await firstValueFrom(
      this.http.post<{ challengeId: string; options: AuthenticationOptions }>(
        `${this.baseUrl}/passkey/options`,
        {},
      ),
    );
    const response = await this.webauthn.authenticate(options);
    this.state.set(
      await firstValueFrom(
        this.http.post<AuthState>(`${this.baseUrl}/passkey/login`, { challengeId, response }),
      ),
    );
  }

  /** Opens the single sign-on provider; it sends the browser back to the app signed in (or to /login with an error). */
  async loginWithSso(): Promise<void> {
    const { url } = await firstValueFrom(
      this.http.post<{ url: string }>(`${this.baseUrl}/oidc/login`, {}),
    );
    this.openExternal(url);
  }

  getOidcSettings(): Promise<OidcSettings> {
    return firstValueFrom(this.http.get<OidcSettings>(`${this.baseUrl}/oidc`));
  }

  async updateOidcSettings(update: OidcSettingsUpdate): Promise<OidcSettings> {
    const settings = await firstValueFrom(
      this.http.put<OidcSettings>(`${this.baseUrl}/oidc`, update),
    );
    await this.load(); // the sign-in button (oidcLogin) may have changed
    return settings;
  }

  /** Opens the provider to link its identity to the account; it comes back to /account. */
  async linkSso(): Promise<void> {
    const { url } = await firstValueFrom(
      this.http.post<{ url: string }>(`${this.baseUrl}/oidc/link`, {}),
    );
    this.openExternal(url);
  }

  async unlinkSso(): Promise<void> {
    await firstValueFrom(this.http.delete<void>(`${this.baseUrl}/oidc/link`));
    await this.load();
  }

  /** True once after the user signed out (consumed by the login screen). */
  takeSignedOutByUser(): boolean {
    const value = this.signedOutByUser;
    this.signedOutByUser = false;
    return value;
  }

  async logout(): Promise<void> {
    this.signedOutByUser = true;
    try {
      await firstValueFrom(this.http.post<void>(`${this.baseUrl}/logout`, {}));
    } finally {
      this.markSignedOut();
    }
  }

  async updateAccount(update: AccountUpdate): Promise<void> {
    this.state.set(
      await firstValueFrom(this.http.put<AuthState>(`${this.baseUrl}/account`, update)),
    );
  }

  listPasskeys(): Promise<PasskeyInfo[]> {
    return firstValueFrom(this.http.get<PasskeyInfo[]>(`${this.baseUrl}/passkeys`));
  }

  /** Registers a passkey of this device; returns the updated list. */
  async addPasskey(name: string): Promise<PasskeyInfo[]> {
    const options = await firstValueFrom(
      this.http.post<RegistrationOptions>(`${this.baseUrl}/passkeys/options`, {}),
    );
    const response = await this.webauthn.register(options);
    const passkeys = await firstValueFrom(
      this.http.post<PasskeyInfo[]>(`${this.baseUrl}/passkeys`, { name, response }),
    );
    this.state.update((s) => (s ? { ...s, hasPasskeys: true } : s));
    return passkeys;
  }

  renamePasskey(id: string, name: string): Promise<PasskeyInfo[]> {
    return firstValueFrom(
      this.http.patch<PasskeyInfo[]>(`${this.baseUrl}/passkeys/${encodeURIComponent(id)}`, {
        name,
      }),
    );
  }

  async deletePasskey(id: string): Promise<void> {
    await firstValueFrom(
      this.http.delete<void>(`${this.baseUrl}/passkeys/${encodeURIComponent(id)}`),
    );
  }

  listSessions(): Promise<SessionInfo[]> {
    return firstValueFrom(this.http.get<SessionInfo[]>(`${this.baseUrl}/sessions`));
  }

  /** Signs out every other session. */
  endOtherSessions(): Promise<{ ended: number }> {
    return firstValueFrom(this.http.delete<{ ended: number }>(`${this.baseUrl}/sessions`));
  }

  async endSession(id: string): Promise<void> {
    await firstValueFrom(
      this.http.delete<void>(`${this.baseUrl}/sessions/${encodeURIComponent(id)}`),
    );
  }

  listApiTokens(): Promise<ApiTokenInfo[]> {
    return firstValueFrom(this.http.get<ApiTokenInfo[]>(`${this.baseUrl}/api-tokens`));
  }

  /** Creates an API token; the response is the only time its value is sent. */
  createApiToken(body: NewApiToken): Promise<CreatedApiToken> {
    return firstValueFrom(this.http.post<CreatedApiToken>(`${this.baseUrl}/api-tokens`, body));
  }

  async deleteApiToken(id: number): Promise<void> {
    await firstValueFrom(this.http.delete<void>(`${this.baseUrl}/api-tokens/${id}`));
  }
}
