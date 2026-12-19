import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { SELFHST_INDEX_URL } from '../../core/api.service';
import { settle } from '../../testing';
import { WatchedRepository } from '../../core/models';
import { RepositorySettingsDialog } from './repository-settings.dialog';

const repo: WatchedRepository = {
  id: 7,
  provider: 'github',
  host: null,
  owner: 'dani-garcia',
  name: 'vaultwarden',
  fullName: 'dani-garcia/vaultwarden',
  url: 'https://github.com/dani-garcia/vaultwarden',
  avatarUrl: 'https://avatars.githubusercontent.com/dani-garcia?s=64',
  icon: null,
  groupId: null,
  iconUrls: [],
  webSource: null,
  includePrereleases: false,
  releaseSource: 'releases',
  versionPattern: null,
  isEnabled: true,
  lastSeenTag: '1.32.0',
  lastSeenUrl: null,
  lastSeenPublishedAt: null,
  lastCheckedAt: null,
  lastError: null,
  createdAt: '2026-01-01T00:00:00Z',
  installedVersionUrl: null,
  installedVersionField: null,
  installedVersionFormat: null,
  installedVersionPattern: null,
  installedVersionHeaders: [],
  installedVersion: null,
  installedVersionSource: 'none',
  installedVersionApp: null,
  installedVersionCheckedAt: null,
  installedVersionError: null,
  installedVersions: [],
  updateAvailable: null,
  hasAccessToken: false,
  accessTokenMasked: null,
  osvEcosystem: null,
  osvPackage: null,
  advisories: { total: 0, affecting: 0, highestSeverity: null, checkedAt: null, error: null },
};

describe('RepositorySettingsDialog', () => {
  it('previews a selfh.st icon while typing and saves it', async () => {
    await TestBed.configureTestingModule({
      imports: [RepositorySettingsDialog],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(RepositorySettingsDialog);
    fixture.componentRef.setInput('repository', repo);
    await settle(fixture);

    const el = fixture.nativeElement as HTMLElement;
    const preview = () =>
      el.querySelector<HTMLImageElement>('.dialog-head app-avatar img')!.getAttribute('src');
    expect(preview()).toBe(repo.avatarUrl);
    expect(el.querySelector('app-unsaved-changes')).toBeNull();
    const icon = el.querySelector<HTMLInputElement>('#repo-icon')!;
    icon.value = 'sh:vaultwarden-light';
    icon.dispatchEvent(new Event('input'));
    await settle(fixture);
    expect(el.querySelector('.dialog-foot app-unsaved-changes')).not.toBeNull();
    expect(preview()).toBe('https://cdn.jsdelivr.net/gh/selfhst/icons/svg/vaultwarden-light.svg');

    // An image that fails to load falls back to the next format, then to the owner's avatar.
    el.querySelector('.dialog-head app-avatar img')!.dispatchEvent(new Event('error'));
    await settle(fixture);
    expect(preview()).toBe('https://cdn.jsdelivr.net/gh/selfhst/icons/png/vaultwarden-light.png');

    el.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
    const request = http.expectOne('/api/repositories/7');
    expect(request.request.body.icon).toBe('sh:vaultwarden-light');
  });

  it('watches tags with a version pattern, checking the pattern before saving', async () => {
    await TestBed.configureTestingModule({
      imports: [RepositorySettingsDialog],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(RepositorySettingsDialog);
    fixture.componentRef.setInput('repository', repo);
    await settle(fixture);

    const el = fixture.nativeElement as HTMLElement;
    const watch = el.querySelector<HTMLSelectElement>('#repo-release-source')!;
    expect(watch.value).toBe('releases');
    watch.value = 'tags';
    watch.dispatchEvent(new Event('change'));
    const pattern = el.querySelector<HTMLInputElement>('#repo-version-pattern')!;
    pattern.value = '^TS-(';
    pattern.dispatchEvent(new Event('input'));
    await settle(fixture);
    expect(el.querySelector('.dialog-foot app-unsaved-changes')).not.toBeNull();
    expect(el.textContent).toContain('The next check sets a new baseline without notifying.');
    expect(el.textContent).toContain('This is not a valid regular expression.');

    el.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
    await settle(fixture);
    http.expectNone('/api/repositories/7');

    pattern.value = ' ^TS-(.+)$ ';
    pattern.dispatchEvent(new Event('input'));
    await settle(fixture);
    el.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
    const request = http.expectOne('/api/repositories/7');
    expect(request.request.body.releaseSource).toBe('tags');
    expect(request.request.body.versionPattern).toBe('^TS-(.+)$');
  });

  it('fills the icon from the visual picker', async () => {
    await TestBed.configureTestingModule({
      imports: [RepositorySettingsDialog],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(RepositorySettingsDialog);
    fixture.componentRef.setInput('repository', repo);
    await settle(fixture);

    const el = fixture.nativeElement as HTMLElement;
    [...el.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent?.includes('Browse'))!
      .click();
    await settle(fixture);
    http.expectOne(SELFHST_INDEX_URL).flush([
      {
        Name: 'Vaultwarden',
        Reference: 'vaultwarden',
        SVG: 'Yes',
        Light: 'No',
        Dark: 'No',
        Category: '',
        Tags: '',
      },
    ]);
    await settle(fixture);
    // The search starts with the repository name.
    el.querySelector<HTMLButtonElement>('app-icon-picker-dialog .tile')!.click();
    await settle(fixture);
    expect(el.querySelector<HTMLInputElement>('#repo-icon')!.value).toBe('sh:vaultwarden');
    expect(el.querySelector('app-icon-picker-dialog .dialog-card')).toBeNull();
  });

  it('sends null to use the owner avatar again', async () => {
    await TestBed.configureTestingModule({
      imports: [RepositorySettingsDialog],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(RepositorySettingsDialog);
    fixture.componentRef.setInput('repository', {
      ...repo,
      icon: 'https://example.com/a.png',
      iconUrls: ['https://example.com/a.png'],
    });
    await settle(fixture);

    const el = fixture.nativeElement as HTMLElement;
    const icon = el.querySelector<HTMLInputElement>('#repo-icon')!;
    expect(icon.value).toBe('https://example.com/a.png');
    icon.value = '';
    icon.dispatchEvent(new Event('input'));
    el.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
    expect(http.expectOne('/api/repositories/7').request.body.icon).toBeNull();
  });

  it('suggests existing groups and saves a new or no group', async () => {
    await TestBed.configureTestingModule({
      imports: [RepositorySettingsDialog],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(RepositorySettingsDialog);
    const group = (id: number, name: string) => ({
      id,
      name,
      icon: null,
      iconUrls: [],
      repositoryCount: 1,
    });
    fixture.componentRef.setInput('groups', [group(1, 'Home'), group(2, 'Media')]);
    fixture.componentRef.setInput('repository', { ...repo, groupId: 2 });
    await settle(fixture);

    const el = fixture.nativeElement as HTMLElement;
    const input = el.querySelector<HTMLInputElement>('#repo-group')!;
    const options = () =>
      [...el.querySelectorAll('#repo-group-list [role=option]')].map((o) =>
        o.textContent?.replace(/\s+/g, ' ').trim(),
      );
    await fixture.whenStable();
    expect(input.value).toBe('Media');
    expect(el.querySelector('#repo-group-list')).toBeNull();

    // Opening lists every group, the current one is checked.
    input.dispatchEvent(new Event('focus'));
    await settle(fixture);
    expect(options()).toEqual(['Home', 'Media']);
    expect(el.querySelector('#repo-group-list [aria-selected=true]')?.textContent).toContain(
      'Media',
    );

    // Typing filters the groups and offers a new one; arrows and Enter pick a suggestion.
    input.value = 'e';
    input.dispatchEvent(new Event('input'));
    await settle(fixture);
    expect(options()).toEqual(['New group e', 'Home', 'Media']);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await settle(fixture);
    expect(input.value).toBe('Home');
    expect(el.querySelector('#repo-group-list')).toBeNull();

    input.value = ' Security ';
    input.dispatchEvent(new Event('input'));
    await settle(fixture);
    expect(options()).toEqual(['New group Security']);
    el.querySelector('#repo-group-list [role=option]')!.dispatchEvent(new MouseEvent('mousedown'));
    await settle(fixture);
    expect(el.querySelector('.dialog-foot app-unsaved-changes')).not.toBeNull();
    el.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
    expect(http.expectOne('/api/repositories/7').request.body.groupName).toBe('Security');

    input.value = '';
    input.dispatchEvent(new Event('input'));
    el.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
    expect(http.expectOne('/api/repositories/7').request.body.groupName).toBeNull();
  });

  it('saves the installed-version URL when the form is submitted', async () => {
    await TestBed.configureTestingModule({
      imports: [RepositorySettingsDialog],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(RepositorySettingsDialog);
    const saved: WatchedRepository[] = [];
    fixture.componentInstance.saved.subscribe((r) => saved.push(r));
    fixture.componentRef.setInput('repository', repo);
    await settle(fixture);

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('#version-url')).toBeNull(); // source "Nothing"
    const source = el.querySelector<HTMLSelectElement>('#version-source')!;
    source.value = 'url';
    source.dispatchEvent(new Event('change'));
    await settle(fixture);
    const url = el.querySelector<HTMLInputElement>('#version-url')!;
    url.value = 'https://vault.lan/api/version';
    url.dispatchEvent(new Event('input'));
    // A click (not a synthetic submit) guards against handlers that cancel the default action.
    el.querySelector<HTMLButtonElement>('button[type=submit]')!.click();

    const request = http.expectOne('/api/repositories/7');
    expect(request.request.method).toBe('PUT');
    expect(request.request.body.installedVersionUrl).toBe('https://vault.lan/api/version');
    expect(request.request.body.installedVersionField).toBeNull();
    expect(request.request.body.installedVersionFormat).toBeNull();
    expect(request.request.body.installedVersionPattern).toBeNull();
    expect(request.request.body.installedVersionHeaders).toEqual([]);
    expect('accessToken' in request.request.body).toBe(false); // untouched token field = keep
    request.flush({
      ...repo,
      installedVersionUrl: 'https://vault.lan/api/version',
      installedVersion: '1.31.0',
      updateAvailable: true,
    });
    await settle(fixture);

    expect(saved[0]?.installedVersion).toBe('1.31.0');
  });

  it('reads the version URL as a web page with a selector and a pattern', async () => {
    await TestBed.configureTestingModule({
      imports: [RepositorySettingsDialog],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(RepositorySettingsDialog);
    fixture.componentRef.setInput('repository', {
      ...repo,
      installedVersionSource: 'url',
      installedVersionUrl: 'https://vault.lan/about',
    });
    await settle(fixture);

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('#version-url-pattern')).toBeNull(); // auto has no pattern
    const format = el.querySelector<HTMLSelectElement>('#version-format')!;
    format.value = 'text';
    format.dispatchEvent(new Event('change'));
    await settle(fixture);
    expect(el.querySelector('#version-field')).toBeNull(); // text has no path or selector

    // The text format needs a pattern before testing.
    el.querySelector<HTMLButtonElement>('.test-row button')!.click();
    await settle(fixture);
    http.expectNone('/api/installed-version/test');
    expect(el.textContent).toContain('Fix the version pattern first.');

    format.value = 'html';
    format.dispatchEvent(new Event('change'));
    await settle(fixture);
    expect(el.querySelector('label[for=version-field]')?.textContent).toContain('Version selector');
    const field = el.querySelector<HTMLInputElement>('#version-field')!;
    field.value = ' footer .version ';
    field.dispatchEvent(new Event('input'));
    const pattern = el.querySelector<HTMLInputElement>('#version-url-pattern')!;
    pattern.value = String.raw`v(\d+)`;
    pattern.dispatchEvent(new Event('input'));
    await settle(fixture);

    el.querySelector<HTMLButtonElement>('.test-row button')!.click();
    const test = http.expectOne('/api/installed-version/test');
    expect(test.request.body).toEqual(
      expect.objectContaining({
        url: 'https://vault.lan/about',
        format: 'html',
        field: 'footer .version',
        pattern: String.raw`v(\d+)`,
      }),
    );
    test.flush({ version: '4.2', preview: '<html>…' });
    await settle(fixture);
    expect(el.textContent).toContain('Detected 4.2');

    el.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
    const request = http.expectOne('/api/repositories/7');
    expect(request.request.body.installedVersionFormat).toBe('html');
    expect(request.request.body.installedVersionField).toBe('footer .version');
    expect(request.request.body.installedVersionPattern).toBe(String.raw`v(\d+)`);
  });

  it('keeps saved header values unless they are re-entered', async () => {
    await TestBed.configureTestingModule({
      imports: [RepositorySettingsDialog],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(RepositorySettingsDialog);
    fixture.componentRef.setInput('repository', {
      ...repo,
      installedVersionUrl: 'https://vault.lan/api/version',
      installedVersionSource: 'url',
      installedVersionHeaders: [{ name: 'Authorization', hasValue: true }],
    });
    await settle(fixture);

    const el = fixture.nativeElement as HTMLElement;
    const value = el.querySelector<HTMLInputElement>('.header-row input[type=password]')!;
    expect(value.placeholder).toContain('Saved');

    [...el.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent?.includes('Add header'))!
      .click();
    await settle(fixture);
    const rows = el.querySelectorAll('.header-row');
    expect(rows.length).toBe(2);
    const [name, val] = [...rows[1]!.querySelectorAll<HTMLInputElement>('input')];
    name!.value = 'X-Api-Key';
    name!.dispatchEvent(new Event('input'));
    val!.value = 'k1';
    val!.dispatchEvent(new Event('input'));

    el.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
    const request = http.expectOne('/api/repositories/7');
    expect(request.request.body.installedVersionHeaders).toEqual([
      { name: 'Authorization', value: null },
      { name: 'X-Api-Key', value: 'k1' },
    ]);
  });

  it('sets, keeps and removes the repository token without ever showing it', async () => {
    await TestBed.configureTestingModule({
      imports: [RepositorySettingsDialog],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(RepositorySettingsDialog);
    fixture.componentRef.setInput('repository', {
      ...repo,
      hasAccessToken: true,
      accessTokenMasked: 'gith…1234',
    });
    await settle(fixture);

    const el = fixture.nativeElement as HTMLElement;
    const token = el.querySelector<HTMLInputElement>('#repo-token')!;
    expect(token.value).toBe('');
    expect(token.placeholder).toContain('gith…1234');

    [...el.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent?.includes('Remove it'))!
      .click();
    await settle(fixture);
    el.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
    const request = http.expectOne('/api/repositories/7');
    expect(request.request.body.accessToken).toBeNull();
    request.flush({ ...repo });
    await settle(fixture);
    http.verify();
  });

  it('reads the installed version from an app on a machine and links it', async () => {
    await TestBed.configureTestingModule({
      imports: [RepositorySettingsDialog],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(RepositorySettingsDialog);
    fixture.componentRef.setInput('repository', repo);
    await settle(fixture);
    http.expectNone('/api/machine-apps'); // loaded only when needed

    const el = fixture.nativeElement as HTMLElement;
    const choose = async (id: string, value: string) => {
      const select = el.querySelector<HTMLSelectElement>(id)!;
      select.value = value;
      select.dispatchEvent(new Event('change'));
      await settle(fixture);
    };
    await choose('#version-source', 'machine');
    expect(el.textContent).toContain('Loading apps on your machines…');
    http.expectOne('/api/machine-apps').flush([
      {
        machine: { kind: 'target', id: 1, name: 'vaultwarden' },
        apps: [
          {
            kind: 'app',
            id: 3,
            name: 'Vaultwarden',
            installedVersion: '1.30.0',
            checkedAt: null,
            repositoryId: null,
            repository: null,
          },
        ],
      },
      {
        machine: { kind: 'endpoint', id: 2, name: 'NAS' },
        apps: [
          {
            kind: 'docker',
            id: 4,
            name: 'vaultwarden',
            installedVersion: '1.31.0',
            checkedAt: null,
            repositoryId: 9,
            repository: 'acme/other',
          },
          {
            kind: 'docker',
            id: 5,
            name: 'db',
            installedVersion: null,
            checkedAt: null,
            repositoryId: null,
            repository: null,
          },
        ],
      },
    ]);
    await settle(fixture);
    const options = (id: string) =>
      [...el.querySelectorAll<HTMLOptionElement>(`${id} option`)].map((o) => o.textContent!.trim());
    expect(options('#version-machine')).toEqual([
      'Choose a machine…',
      'vaultwarden',
      'NAS (Docker)',
    ]);

    // Saving without an app asks for one.
    el.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
    await settle(fixture);
    http.expectNone('/api/repositories/7');
    expect(el.querySelector('.save-error')?.textContent).toContain('Choose the app');

    await choose('#version-machine', 'endpoint:2');
    expect(options('#version-app')).toEqual([
      'Choose an app…',
      'vaultwarden (container) – 1.31.0',
      'db (container) – version not known yet',
    ]);
    await choose('#version-app', 'docker:4');
    expect(el.querySelector('.machine-warning')?.textContent).toContain('acme/other');

    el.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
    const request = http.expectOne('/api/repositories/7');
    expect(request.request.body.installedVersionApp).toEqual({ kind: 'docker', id: 4 });
    expect('installedVersion' in request.request.body).toBe(false);
  });

  it('shows the app the installed version is read from and stops reading it', async () => {
    await TestBed.configureTestingModule({
      imports: [RepositorySettingsDialog],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(RepositorySettingsDialog);
    fixture.componentRef.setInput('repository', {
      ...repo,
      installedVersion: '1.30.0',
      installedVersionSource: 'machine',
      installedVersionApp: { kind: 'app', id: 3, name: 'Vaultwarden', machine: 'vaultwarden' },
    });
    await settle(fixture);
    http.expectOne('/api/machine-apps').flush([
      {
        machine: { kind: 'target', id: 1, name: 'vaultwarden' },
        apps: [
          {
            kind: 'app',
            id: 3,
            name: 'Vaultwarden',
            installedVersion: '1.30.0',
            checkedAt: null,
            repositoryId: 7,
            repository: 'dani-garcia/vaultwarden',
          },
        ],
      },
    ]);
    await settle(fixture);
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector<HTMLSelectElement>('#version-machine')!.value).toBe('target:1');
    expect(el.querySelector<HTMLSelectElement>('#version-app')!.value).toBe('app:3');
    expect(el.querySelector('app-unsaved-changes')).toBeNull();

    const source = el.querySelector<HTMLSelectElement>('#version-source')!;
    source.value = 'manual';
    source.dispatchEvent(new Event('change'));
    await settle(fixture);
    el.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
    const request = http.expectOne('/api/repositories/7');
    expect(request.request.body.installedVersionApp).toBeNull();
    expect(request.request.body.installedVersion).toBeNull();
  });

  it('saves the OSV.dev package only with both the ecosystem and the name', async () => {
    await TestBed.configureTestingModule({
      imports: [RepositorySettingsDialog],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(RepositorySettingsDialog);
    fixture.componentRef.setInput('repository', repo);
    await settle(fixture);
    const el = fixture.nativeElement as HTMLElement;

    const ecosystem = el.querySelector<HTMLSelectElement>('#osv-ecosystem')!;
    const name = el.querySelector<HTMLInputElement>('#osv-package')!;
    expect(name.disabled).toBe(true);
    ecosystem.value = 'Go';
    ecosystem.dispatchEvent(new Event('change'));
    await settle(fixture);
    name.value = ' github.com/dani-garcia/vaultwarden ';
    name.dispatchEvent(new Event('input'));
    el.querySelector<HTMLButtonElement>('button[type=submit]')!.click();

    const request = http.expectOne('/api/repositories/7');
    expect(request.request.body.osvEcosystem).toBe('Go');
    expect(request.request.body.osvPackage).toBe('github.com/dani-garcia/vaultwarden');
  });

  it('saves an installed version entered by hand and clears the URL', async () => {
    await TestBed.configureTestingModule({
      imports: [RepositorySettingsDialog],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(RepositorySettingsDialog);
    fixture.componentRef.setInput('repository', {
      ...repo,
      installedVersionUrl: 'https://vault.lan/api/version',
      installedVersionSource: 'url',
      installedVersion: '1.31.0',
    });
    await settle(fixture);
    const el = fixture.nativeElement as HTMLElement;

    const source = el.querySelector<HTMLSelectElement>('#version-source')!;
    source.value = 'manual';
    source.dispatchEvent(new Event('change'));
    await settle(fixture);
    expect(el.querySelector('#version-url')).toBeNull();
    const manual = el.querySelector<HTMLInputElement>('#manual-version')!;
    expect(manual.value).toBe(''); // the version read from the URL is not offered as typed
    manual.value = ' 1.30.0 ';
    manual.dispatchEvent(new Event('input'));
    el.querySelector<HTMLButtonElement>('button[type=submit]')!.click();

    const request = http.expectOne('/api/repositories/7');
    expect(request.request.body.installedVersionUrl).toBeNull();
    expect(request.request.body.installedVersion).toBe('1.30.0');
  });

  it('does not send the version read from the URL back as one entered by hand', async () => {
    await TestBed.configureTestingModule({
      imports: [RepositorySettingsDialog],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(RepositorySettingsDialog);
    fixture.componentRef.setInput('repository', {
      ...repo,
      installedVersionUrl: 'https://vault.lan/api/version',
      installedVersionSource: 'url',
      installedVersion: '1.31.0',
    });
    await settle(fixture);
    (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('button[type=submit]')!
      .click();

    const request = http.expectOne('/api/repositories/7');
    expect(request.request.body.installedVersionUrl).toBe('https://vault.lan/api/version');
    expect('installedVersion' in request.request.body).toBe(false);
  });

  describe('of a web source', () => {
    const web: WatchedRepository = {
      ...repo,
      provider: 'web',
      host: 'www.truenas.com',
      owner: 'web',
      name: 'TrueNAS',
      fullName: 'www.truenas.com/web/truenas',
      url: 'https://www.truenas.com/docs/softwarereleases/',
      avatarUrl: null,
      versionPattern: null,
      webSource: {
        url: 'https://www.truenas.com/docs/softwarereleases/',
        format: 'html',
        items: null,
        version: 'dt a.gdoc-props__title',
        date: null,
        link: null,
        userAgent: null,
      },
    };

    async function open(repository: WatchedRepository) {
      await TestBed.configureTestingModule({
        imports: [RepositorySettingsDialog],
        providers: [provideHttpClient(), provideHttpClientTesting()],
      }).compileComponents();
      const http = TestBed.inject(HttpTestingController);
      const fixture = TestBed.createComponent(RepositorySettingsDialog);
      fixture.componentRef.setInput('repository', repository);
      await settle(fixture);
      return { http, fixture, el: fixture.nativeElement as HTMLElement };
    }

    it('edits the page and pattern and leaves out settings of git repositories', async () => {
      const { http, fixture, el } = await open(web);
      expect(el.querySelector('.dialog-head h2')?.textContent).toContain('Web page settings');
      expect(el.querySelector('.dialog-head')?.textContent).toContain('www.truenas.com');
      expect(el.querySelector('.dialog-head')?.textContent).not.toContain('/web/');
      expect(el.querySelector('#repo-token')).toBeNull();
      expect(el.querySelector('#osv-ecosystem')).toBeNull();
      expect(el.querySelector('#repo-release-source')).toBeNull();
      expect(el.querySelector('#repo-version-pattern')).toBeNull();
      expect(el.querySelector<HTMLInputElement>('#repo-web-name')!.value).toBe('TrueNAS');
      expect(el.querySelector<HTMLInputElement>('#repo-web-version')!.value).toBe(
        'dt a.gdoc-props__title',
      );
      expect(el.querySelector('app-unsaved-changes')).toBeNull();

      const pattern = el.querySelector<HTMLInputElement>('#repo-web-pattern')!;
      pattern.value = '(\\d+\\.\\d+(?:\\.\\d+)?)';
      pattern.dispatchEvent(new Event('input'));
      await settle(fixture);
      expect(el.querySelector('.dialog-foot app-unsaved-changes')).not.toBeNull();

      el.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
      const request = http.expectOne('/api/repositories/7');
      expect(request.request.body.name).toBe('TrueNAS');
      expect(request.request.body.webSource).toEqual(web.webSource);
      expect(request.request.body.versionPattern).toBe('(\\d+\\.\\d+(?:\\.\\d+)?)');
      expect('accessToken' in request.request.body).toBe(false);
      expect('releaseSource' in request.request.body).toBe(false);
    });

    it('shows validation errors at the web page fields', async () => {
      const { http, fixture, el } = await open(web);
      el.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
      http.expectOne('/api/repositories/7').flush(
        {
          status: 409,
          title: 'Conflict',
          errors: { name: ['A web page named TrueNAS is already watched on www.truenas.com.'] },
        },
        { status: 409, statusText: 'Conflict' },
      );
      await settle(fixture);
      expect(
        el.querySelector('#repo-web-name')!.parentElement!.querySelector('.error')?.textContent,
      ).toContain('already watched');
      expect(el.querySelector('.save-error')).toBeNull();

      el.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
      http.expectOne('/api/repositories/7').flush(
        {
          status: 409,
          title: 'Conflict',
          detail: 'A web page named TrueNAS is already watched.',
        },
        { status: 409, statusText: 'Conflict' },
      );
      await settle(fixture);
      expect(el.querySelector('.save-error')?.textContent).toContain('already watched');
    });

    it('tests the page with the pre-release setting of the repository', async () => {
      const { http, fixture, el } = await open({ ...web, includePrereleases: true });
      [...el.querySelectorAll<HTMLButtonElement>('button')]
        .find((b) => b.textContent?.trim() === 'Test')!
        .click();
      await settle(fixture);
      const request = http.expectOne('/api/web-sources/preview');
      expect(request.request.body).toEqual({
        webSource: web.webSource,
        versionPattern: null,
        includePrereleases: true,
      });
    });
  });
});
