import FolderPicker from '#lib/folder-permissions/FolderPicker.svelte';
import { sortFolders } from '#lib/folder-permissions/api.ts';
import { getFolderPermissionsText } from '#lib/folder-permissions/text.ts';
import { render } from 'vitest-browser-svelte';

const folders = [
  'Familia',
  'Familia Suarez',
  'Familia/Viajes',
  'Familia/Viajes/Roma 10',
  'Familia/Viajes/Roma 2',
  'Personal',
];

describe('sortFolders', () => {
  it('keeps subfolders under their folder and orders numbers like a file explorer', () => {
    expect(sortFolders([...folders].reverse())).toEqual([
      'Familia',
      'Familia/Viajes',
      'Familia/Viajes/Roma 2',
      'Familia/Viajes/Roma 10',
      'Familia Suarez',
      'Personal',
    ]);
  });
});

describe('FolderPicker', () => {
  const props = { folders, value: '', label: 'Carpeta de destino', text: getFolderPermissionsText('es') };

  const getNames = (screen: { getByRole: (role: 'listitem') => { elements: () => Element[] } }) =>
    screen
      .getByRole('listitem')
      .elements()
      .map((element) => element.textContent?.trim());

  it('starts with the main folders and opens one level at a time', async () => {
    const screen = await render(FolderPicker, props);
    await expect.element(screen.getByRole('button', { name: 'Personal' })).toBeVisible();
    expect(getNames(screen)).toEqual(['Familia', 'Familia Suarez', 'Personal']);

    await screen.getByRole('button', { name: 'Desplegar Familia' }).click();
    await expect.element(screen.getByRole('button', { name: 'Viajes', exact: true })).toBeVisible();
    expect(getNames(screen)).toEqual(['Familia', 'Viajes', 'Familia Suarez', 'Personal']);

    await screen.getByRole('button', { name: 'Plegar Familia' }).click();
    await expect.element(screen.getByRole('button', { name: 'Viajes', exact: true })).not.toBeInTheDocument();
  });

  it('shows where a folder found by searching is', async () => {
    const screen = await render(FolderPicker, props);

    await screen.getByPlaceholder('Buscar carpeta').fill('roma 2');
    await screen.getByRole('button', { name: 'Familia/Viajes/Roma 2' }).click();
    await screen.getByPlaceholder('Buscar carpeta').fill('');

    await expect
      .element(screen.getByRole('button', { name: 'Roma 2', exact: true }))
      .toHaveAttribute('aria-pressed', 'true');
    expect(getNames(screen)).toEqual(['Familia', 'Viajes', 'Roma 2', 'Roma 10', 'Familia Suarez', 'Personal']);
  });

  it('shows the path of folders whose parent is not on the list', async () => {
    const screen = await render(FolderPicker, {
      ...props,
      folders: ['Familia/Viajes', 'Familia/Viajes/2019/Roma', 'Personal/Boda'],
    });

    await screen.getByRole('button', { name: 'Desplegar Familia/Viajes' }).click();
    await expect.element(screen.getByRole('button', { name: '2019/Roma', exact: true })).toBeVisible();
    expect(getNames(screen)).toEqual(['Familia/Viajes', '2019/Roma', 'Personal/Boda']);
  });
});
