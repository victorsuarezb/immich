import { planFolderChoices, type RepeatCopy, type RepeatGroup } from '#lib/folder-permissions/repeats.ts';
import { getFolderPermissionsText } from '#lib/folder-permissions/text.ts';
import { modalManager } from '@immich/ui';
import { render } from 'vitest-browser-svelte';
import { userEvent } from 'vitest/browser';
import RepeatedPhotos from './RepeatedPhotos.svelte';

const DINNER = 'Familia/2016 12 29 Cena Hermanos';
const CHRISTMAS = 'Familia/2016 12 29 Navidades';

const copy = (id: string, extra: Partial<RepeatCopy> = {}): RepeatCopy => ({
  id,
  ownerId: 'dinner',
  folder: DINNER,
  name: 'IMG_0002.jpg',
  type: 'IMAGE',
  width: 4000,
  height: 3000,
  size: 4 * 1024 * 1024,
  hasFileDate: true,
  dateTimeOriginal: '2016-12-29T20:00:00.000Z',
  timeZone: 'UTC+1',
  latitude: null,
  longitude: null,
  place: null,
  description: null,
  rating: null,
  camera: null,
  tags: [],
  people: [],
  hasRaw: false,
  hasMotion: false,
  isForwarded: false,
  isTemporary: false,
  nameDate: null,
  ...extra,
});

const forwarded = (id: string, extra: Partial<RepeatCopy> = {}) =>
  copy(id, {
    ownerId: 'christmas',
    folder: CHRISTMAS,
    name: '20161229-WA0002.jpg',
    width: 1600,
    height: 1200,
    size: 300 * 1024,
    hasFileDate: false,
    isForwarded: true,
    ...extra,
  });

const group = (extra: Partial<RepeatGroup> = {}): RepeatGroup => ({
  copies: [copy('original'), forwarded('whatsapp')],
  suggestion: { id: 'original', reasons: ['resolution', 'original'] },
  conflicts: [],
  ...extra,
});

const scanned = { running: false, scannedAt: '2026-12-20T10:00:00.000Z', failed: 0 };

describe('RepeatedPhotos', () => {
  let groups: RepeatGroup[];
  let scans: unknown[];
  let sent: { path: string; body: Record<string, unknown> }[];

  beforeEach(() => {
    groups = [group()];
    scans = [scanned];
    sent = [];
    const fetch = vi.fn((url: string, init?: RequestInit) => {
      const { pathname, searchParams } = new URL(url, location.href);
      const path = pathname.split('/folder-permissions/', 2)[1];
      if (path === 'repeats/scan') {
        return Promise.resolve(Response.json(scans.length > 1 ? scans.shift() : scans[0]));
      }
      if (init?.method === 'POST') {
        const body = JSON.parse(init.body as string) as { choices?: { keepId: string }[] };
        sent.push({ path, body });
        const kept = (body.choices ?? []).map(({ keepId }) => keepId);
        groups = groups.filter(({ copies }) => body.choices && copies.every(({ id }) => !kept.includes(id)));
        return Promise.resolve(Response.json({ removed: kept.length, skipped: [], dismissed: 1 }));
      }
      const offset = Number(searchParams.get('offset'));
      return Promise.resolve(
        Response.json({
          counts: { identical: groups.length, smaller: 0, similar: 0 },
          total: groups.length,
          pairs: groups.length > 0 ? [{ folders: [DINNER, CHRISTMAS], count: groups.length }] : [],
          groups: groups.slice(offset, offset + Number(searchParams.get('limit'))),
          viewers: { dinner: ['Ana', 'Luis'], christmas: ['Ana', 'Carmen'] },
        }),
      );
    });
    vi.stubGlobal('fetch', fetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const show = () => render(RepeatedPhotos, { text: getFolderPermissionsText('es'), pollMs: 10 });

  it('shows what each copy weighs, the suggested one and who would stop seeing it', async () => {
    const screen = await show();

    await expect.element(screen.getByText(/^4 MiB$/)).toBeVisible();
    await expect.element(screen.getByText(/^300 KiB$/)).toBeVisible();
    await expect.element(screen.getByText('tiene más resolución, no está reenviada')).toBeVisible();
    await expect.element(screen.getByText('Reenviada por WhatsApp')).toBeVisible();
    await expect.element(screen.getByText(/No la conserva/)).toBeVisible();
    await expect.element(screen.getByTestId('repeat-lost-viewers')).toHaveTextContent('Dejarán de verla: Carmen');
  });

  it('removes the others and keeps the suggested one', async () => {
    const screen = await show();
    await userEvent.click(screen.getByRole('button', { name: 'Quitar las demás' }));

    await expect.element(screen.getByText('No queda ninguna de este tipo')).toBeVisible();
    expect(sent).toEqual([
      { path: 'repeats/resolve', body: { choices: [{ keepId: 'original', removeIds: ['whatsapp'], values: {} }] } },
    ]);
  });

  it('keeps the good copy in the folder of the other one', async () => {
    const screen = await show();
    await userEvent.selectOptions(screen.getByLabelText('Dejarla en la carpeta'), CHRISTMAS);
    await expect.element(screen.getByTestId('repeat-lost-viewers')).toHaveTextContent('Dejarán de verla: Luis');
    await userEvent.click(screen.getByRole('button', { name: 'Quitar las demás' }));

    await vi.waitFor(() =>
      expect(sent[0]?.body).toEqual({
        choices: [{ keepId: 'original', removeIds: ['whatsapp'], values: {}, folderOf: 'whatsapp' }],
      }),
    );
  });

  it('lets choose another copy and which data counts', async () => {
    groups = [
      group({
        copies: [copy('original', { description: 'Cena' }), forwarded('whatsapp', { description: 'Navidad' })],
        conflicts: ['description'],
      }),
    ];
    const screen = await show();
    await userEvent.click(screen.getByRole('radio').nth(1));
    await userEvent.selectOptions(screen.getByLabelText('descripción'), `Cena (${DINNER})`);
    await userEvent.click(screen.getByRole('button', { name: 'Quitar las demás' }));

    await vi.waitFor(() =>
      expect(sent[0]?.body).toEqual({
        choices: [{ keepId: 'whatsapp', removeIds: ['original'], values: { description: 'original' } }],
      }),
    );
  });

  it('suggests to leave the best copy in the definitive folder', async () => {
    groups = [group({ copies: [copy('original', { isTemporary: true }), forwarded('whatsapp')] })];
    const screen = await show();
    await expect.element(screen.getByLabelText('Dejarla en la carpeta')).toHaveValue('whatsapp');
    await userEvent.click(screen.getByRole('button', { name: 'Quitar las demás' }));

    await vi.waitFor(() =>
      expect(sent[0]?.body).toMatchObject({ choices: [{ keepId: 'original', folderOf: 'whatsapp' }] }),
    );
  });

  it('suggests nothing for the similar ones until one is chosen', async () => {
    const screen = await show();
    await userEvent.click(screen.getByRole('button', { name: /^Parecidas/ }));

    await expect.element(screen.getByText('Propuesta')).not.toBeInTheDocument();
    await expect.element(screen.getByRole('button', { name: 'Quitar las demás' })).toBeDisabled();
    await userEvent.click(screen.getByRole('radio').first());
    await expect.element(screen.getByRole('button', { name: 'Quitar las demás' })).toBeEnabled();
  });

  it('keeps all the copies', async () => {
    const screen = await show();
    await userEvent.click(screen.getByRole('button', { name: 'Dejar todas' }));

    await vi.waitFor(() =>
      expect(sent).toEqual([{ path: 'repeats/dismiss', body: { ids: ['original', 'whatsapp'] } }]),
    );
  });

  it('follows the search until it ends', async () => {
    scans = [
      { running: false, scannedAt: null, failed: 0 },
      { running: true, scannedAt: null, failed: 0 },
      { running: true, step: 'content', done: 5, total: 90, scannedAt: null, failed: 0 },
      { running: true, step: 'similar', done: 5, total: 90, scannedAt: null, failed: 0 },
      scanned,
    ];
    const screen = await show();
    await userEvent.click(screen.getByRole('button', { name: 'Buscar repetidas' }));

    await expect.element(screen.getByText(/Última búsqueda/)).toBeVisible();
    await expect.element(screen.getByTestId('repeat-group')).toBeVisible();
  });

  it('removes all the identical ones of a folder, except the doubtful ones', async () => {
    groups = [
      group({
        copies: [copy('x1', { rating: 5 }), forwarded('x2', { rating: 3 })],
        suggestion: { id: 'x1', reasons: [] },
        conflicts: ['rating'],
      }),
      ...Array.from({ length: 60 }, (_, index) =>
        group({
          copies: [copy(`a${index}`), forwarded(`b${index}`)],
          suggestion: { id: `a${index}`, reasons: [] },
        }),
      ),
    ];
    const confirm = vi.spyOn(modalManager, 'showDialog').mockResolvedValue(true as never);
    const screen = await show();
    await userEvent.selectOptions(screen.getByLabelText('Carpetas'), `${DINNER}  ↔  ${CHRISTMAS} (61)`);
    await userEvent.click(screen.getByRole('button', { name: CHRISTMAS }));

    await vi.waitFor(() => expect(groups).toHaveLength(1));
    expect(confirm.mock.calls[0][0]).toMatchObject({ prompt: expect.stringContaining('Dejarán de verla: Luis') });
    const choices = sent.flatMap(({ body }) => body.choices as { keepId: string; removeIds: string[] }[]);
    expect(choices).toHaveLength(60);
    expect(choices[0]).toEqual({ keepId: 'b0', removeIds: ['a0'] });
    await expect.element(screen.getByTestId('repeat-group')).toBeVisible();
  });

  it('removes nothing without the confirmation', async () => {
    vi.spyOn(modalManager, 'showDialog').mockResolvedValue(false as never);
    const screen = await show();
    await userEvent.selectOptions(screen.getByLabelText('Carpetas'), `${DINNER}  ↔  ${CHRISTMAS} (1)`);
    await userEvent.click(screen.getByRole('button', { name: DINNER }));

    expect(sent).toEqual([]);
  });

  it('keeps the name with the date in the chosen folder when nothing else has it', async () => {
    const undated = { hasFileDate: false };
    const named = forwarded('named', { ...undated, nameDate: '2012-08-12T12:00:00.000Z' });
    const copies = [copy('other', undated), named];
    expect(planFolderChoices([group({ copies })], DINNER, CHRISTMAS)).toEqual([
      { keepId: 'named', removeIds: ['other'], folderOf: 'other' },
    ]);
    expect(planFolderChoices([group({ copies })], CHRISTMAS, DINNER)).toEqual([
      { keepId: 'named', removeIds: ['other'] },
    ]);
    const dated = [copy('other'), named];
    expect(planFolderChoices([group({ copies: dated })], DINNER, CHRISTMAS)).toEqual([
      { keepId: 'other', removeIds: ['named'] },
    ]);

    groups = [group({ copies, suggestion: { id: 'named', reasons: ['name'] } })];
    const screen = await show();
    await expect.element(screen.getByText('tiene la fecha en el nombre')).toBeVisible();
    await expect.element(screen.getByText(/Solo en el nombre: Aug 12, 2012/)).toBeVisible();
    await userEvent.click(screen.getByRole('radio').first());
    await expect.element(screen.getByText(/Se le pondrá la fecha.*Aug 12, 2012/)).toBeVisible();
  });

  it('leaves for review the photos with their RAW next to the removed copy', () => {
    const copies = [copy('a', { hasRaw: true }), forwarded('b')];
    expect(planFolderChoices([group({ copies })], CHRISTMAS, DINNER)).toEqual([]);
    expect(planFolderChoices([group({ copies })], DINNER, CHRISTMAS)).toHaveLength(1);
  });

  it('leaves for review the photos with different names on their faces', () => {
    const copies = [copy('a', { people: ['Ana'] }), forwarded('b', { people: ['Luis'] })];
    expect(planFolderChoices([group({ copies })], DINNER, CHRISTMAS)).toEqual([]);
  });
});
