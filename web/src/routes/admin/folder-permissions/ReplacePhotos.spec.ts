import { parsePairList, type ReplacementPreview } from '#lib/folder-permissions/replacement.ts';
import { getFolderPermissionsText } from '#lib/folder-permissions/text.ts';
import { modalManager } from '@immich/ui';
import { render } from 'vitest-browser-svelte';
import { page, userEvent } from 'vitest/browser';
import ReplacePhotos from './ReplacePhotos.svelte';

const text = getFolderPermissionsText('es');
const matrix = [
  [-1, 0, 1],
  [0, 1, 0],
];
const pair = (vieja: string, nueva: string, principal = true) => ({
  vieja,
  nueva,
  principal,
  matriz_vieja_a_nueva: matrix,
});
const pairs = [
  pair('Viajes/Scan_15.JPG', 'Camera Scan/1.jpg', false),
  pair('Viajes/Scan10032.JPG', 'Camera Scan/1.jpg'),
  pair('Navidades/Scan_2.JPG', 'Camera Scan/2.jpg'),
  pair('Navidades/Scan_3.JPG', 'Camera Scan/3.jpg'),
];

const photo = (id: string, folder: string, name: string, width: number) => ({
  id,
  folder,
  name,
  width,
  height: (width * 2) / 3,
});

const preview = (index: number, extra: Partial<ReplacementPreview> = {}): ReplacementPreview => ({
  newPath: `Camera Scan/${index}.jpg`,
  oldPath: `Navidades/Scan_${index}.JPG`,
  missing: [],
  fresh: photo(`new-${index}`, 'Familia/Camera Scan', `${index}.jpg`, 6000),
  old: photo(`old-${index}`, 'Familia/Navidades', `Scan_${index}.JPG`, 1800),
  others: [],
  folder: 'Familia/Navidades',
  name: `${index}.jpg`,
  faces: [{ name: 'Luis', before: [0.1, 0.1, 0.2, 0.3], after: [0.8, 0.1, 0.9, 0.3] }],
  addedPeople: [],
  likeness: 0.9,
  date: '1987-12-25T21:00:00.000Z',
  timeZone: null,
  hasDate: true,
  description: 'Cena de Navidad',
  rating: null,
  latitude: null,
  longitude: null,
  tags: ['Navidad'],
  unused: [],
  ...extra,
});

const choose = async (content: string) => {
  const file = new File([content], 'parejas.json', { type: 'application/json' });
  await userEvent.upload(page.getByLabelText(text.replace_choose), file);
};

describe('parsePairList', () => {
  it('puts the old copies of the same photo together, the main one first', () => {
    const requests = parsePairList(JSON.stringify({ notas: '', parejas: pairs }));
    expect(requests).toHaveLength(3);
    expect(requests[0]).toEqual({
      newPath: 'Camera Scan/1.jpg',
      old: [
        { path: 'Viajes/Scan10032.JPG', matrix },
        { path: 'Viajes/Scan_15.JPG', matrix },
      ],
    });
  });

  it('says where the new photo ends', () => {
    const list = [{ ...pair('Viajes/a.JPG', 'Navidades/1.jpg'), carpeta_destino: 'Navidades' }];
    expect(parsePairList(JSON.stringify(list))).toMatchObject([{ folder: 'Navidades' }]);
  });

  it('refuses other files', () => {
    expect(() => parsePairList('{}')).toThrow();
    expect(() => parsePairList('[{"vieja":"a.jpg"}]')).toThrow();
  });
});

describe('ReplacePhotos component', () => {
  const fetchMock = vi.fn();
  const answer = (value: unknown) => Promise.resolve(Response.json(value));

  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockImplementation(() => answer([]));
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => vi.unstubAllGlobals());

  it('checks the safe pairs, leaves the doubtful ones, and replaces one by one', async () => {
    const confirm = vi.spyOn(modalManager, 'showDialog').mockResolvedValue(true as never);
    fetchMock.mockImplementation((url: string, init: RequestInit) => {
      if (url.endsWith('/replacement/names')) {
        return answer([]);
      }
      if (url.endsWith('/replacement/preview')) {
        return answer([preview(1), preview(2, { likeness: 0.2 }), preview(3, { problem: 'smaller' })]);
      }
      const { items } = JSON.parse(init.body as string);
      return answer({ replaced: [{ newPath: items[0].newPath, id: 'old-1' }], skipped: [] });
    });
    const screen = await render(ReplacePhotos, { props: { text } });
    await choose(JSON.stringify({ parejas: pairs }));

    await expect.element(screen.getByText(text.replace_unlike)).toBeVisible();
    await expect.element(screen.getByText('Familia/Navidades/1.jpg')).toBeVisible();
    await expect.element(screen.getByText(new RegExp(text.replace_problem_smaller))).toBeVisible();
    const boxes = screen.getByRole('checkbox');
    await expect.element(boxes.nth(0)).not.toBeChecked();
    await expect.element(boxes.nth(1)).toBeChecked();
    const face = screen.getByTestId('replace-face').nth(3);
    await expect.element(face).toHaveStyle({ left: '80%', top: '10%' });

    await screen.getByRole('button', { name: 'Sustituir 1' }).click();
    await expect.element(screen.getByText(`${text.replace_done}: 1`)).toBeVisible();
    expect(confirm).toHaveBeenCalledOnce();
    const calls = fetchMock.mock.calls.filter(([url]) => url.endsWith('/replacement'));
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0][1].body)).toMatchObject({
      items: [{ newPath: 'Camera Scan/1.jpg' }],
      batch: expect.any(String),
    });
    await expect.element(screen.getByRole('button', { name: 'Sustituir 0' })).toBeDisabled();
  });

  it('shows what the old photo says and is not used, and the faces that only one has', async () => {
    const other = { timeZone: null, description: null, rating: null, latitude: null, longitude: null };
    const date = '1990-01-02T10:00:00.000Z';
    fetchMock.mockImplementation((url: string) =>
      answer(
        url.endsWith('/names')
          ? []
          : [
              preview(1, {
                unused: [{ ...other, field: 'dateTimeOriginal', dateTimeOriginal: date }],
                faces: [{ name: 'Carmen', before: null, after: [0.1, 0.1, 0.2, 0.3] }],
              }),
              preview(2, {
                unused: [{ ...other, field: 'description', dateTimeOriginal: date, description: 'Lo de antes' }],
                faces: [],
              }),
            ],
      ),
    );
    const screen = await render(ReplacePhotos, { props: { text } });
    await choose(JSON.stringify({ parejas: pairs }));
    await expect.element(screen.getByText('«Lo de antes»')).toBeVisible();
    await expect.element(screen.getByText(/1990/)).toBeVisible();
    expect(screen.getByTestId('replace-face').elements()).toHaveLength(1);
    // Another date is not a reason to doubt
    await expect.element(screen.getByRole('checkbox').nth(0)).not.toBeChecked();
    await expect.element(screen.getByRole('checkbox').nth(1)).toBeChecked();
  });

  it('says that a file is not a list of pairs', async () => {
    const screen = await render(ReplacePhotos, { props: { text } });
    await choose('{"otra":"cosa"}');
    await expect.element(screen.getByText(text.replace_bad_list)).toBeVisible();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('gives the photos replaced before the name of the better one', async () => {
    const names = [{ id: 'a', folder: 'Familia/Navidades', from: 'Scan_78.JPG', to: 'CAM_SCAN_01654.jpg' }];
    let pending = names;
    fetchMock.mockImplementation((_: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        pending = [];
        return answer({ renamed: 1 });
      }
      return answer(pending);
    });
    const screen = await render(ReplacePhotos, { props: { text } });
    await expect.element(screen.getByText('Familia/Navidades/Scan_78.JPG → CAM_SCAN_01654.jpg')).toBeVisible();
    await screen.getByRole('button', { name: 'Ponerles el nombre de la buena (1)' }).click();
    await expect.element(screen.getByTestId('replace-renames')).not.toBeInTheDocument();
  });
});
