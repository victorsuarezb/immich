import { Route } from '#lib/route.ts';
import type { MockData } from '#test/common/data.ts';
import { factory } from '#test/common/factories.ts';
import { expect, test } from '#test/medium/fixtures.ts';
import type { Page } from '@playwright/test';

const folderOwner = factory.user({ name: 'Familia' });

const newPhoto = (originalFileName: string, ownerId = folderOwner.id) =>
  factory.asset({ ownerId, originalPath: `/Familia/Boda/${originalFileName}`, originalFileName });

const mockFolders = async (page: Page, data: MockData, raws: string[] = []) => {
  await page.route('**/api/folder-permissions/me', (route) =>
    route.fulfill({ json: { editableOwnerIds: [folderOwner.id], archiveRoot: null } }),
  );
  await page.route('**/api/folder-permissions/view/paths', (route) =>
    route.fulfill({ json: data.uniqueOriginalPaths() }),
  );
  await page.route('**/api/folder-permissions/view/assets?*', (route, request) => {
    const assets = data.assetsByOriginalPath(new URL(request.url()).searchParams.get('path')!);
    return route.fulfill({ json: assets.filter(({ id }) => !data.getAsset(id)?.isTrashed) });
  });
  // Nobody reads a photo of a shared folder that is in the trash
  await page.route('**/api/assets/*', (route, request) => {
    const asset = data.getAsset(new URL(request.url()).pathname.split('/').at(-1)!);
    return request.method() === 'GET' && asset?.isTrashed && asset.ownerId === folderOwner.id
      ? route.fulfill({ status: 400, json: { message: 'Not found or no asset.read access', statusCode: 400 } })
      : route.fallback();
  });
  await page.route('**/api/admin/folder-permissions/deletion/preview', (route, request) => {
    const { assetIds } = request.postDataJSON() as { assetIds: string[] };
    return route.fulfill({ json: { count: assetIds.length, skipped: 0, raws, days: 30 } });
  });
  await page.route('**/api/admin/folder-permissions/deletion', async (route, request) => {
    const { assetIds } = request.postDataJSON() as { assetIds: string[] };
    data.deleteAssets(assetIds);
    await route.fulfill({ json: { running: false, deletedIds: assetIds, skipped: 0, failed: 0 } });
  });
};

const openDialog = async (page: Page) => {
  await page.getByLabel('menu', { exact: true }).click();
  const option = page.getByRole('menuitem', { name: 'Delete from folder' });
  await expect(option, 'the menu has finished opening').toBeInViewport({ ratio: 1 });
  await option.click();
};

test.describe('deleting photos of a folder', () => {
  test.beforeEach(({ data }) => {
    data.user.isAdmin = true;
  });

  test('they leave the open folder without reloading, after asking', async ({ page, data, app }) => {
    const [first, second, kept] = [newPhoto('a.jpg'), newPhoto('b.jpg'), newPhoto('c.jpg')];
    data.addAssets([first, second, kept]);
    await mockFolders(page, data, ['a.ARW']);
    await page.goto(Route.folders({ path: '/Familia/Boda' }));
    await app.timeline.select(first);
    await app.timeline.select(second);

    await openDialog(page);
    await expect(app.dialog.getByText('a.ARW')).toBeVisible();
    await app.dialogButton('cancel').click();
    await expect(app.timeline.thumbnail(first)).toBeVisible();

    await openDialog(page);
    await app.dialogButton('Delete 2').click();
    await expect(app.timeline.thumbnail(first)).toHaveCount(0);
    await expect(app.timeline.thumbnail(second)).toHaveCount(0);
    await expect(app.timeline.thumbnail(kept)).toBeVisible();
  });

  test('the viewer goes on to the next photo', async ({ page, data, app }) => {
    const [first, second] = [newPhoto('a.jpg'), newPhoto('b.jpg')];
    data.addAssets([first, second]);
    await mockFolders(page, data);
    await page.goto(Route.folders({ path: '/Familia/Boda' }));
    await app.timeline.thumbnail(first).click();
    await app.viewer.waitForAsset(first);
    await expect(app.viewer.deleteButton).toHaveCount(0);
    await page.getByRole('button', { name: 'Delete from folder' }).click();
    await app.dialogButton('Delete 1').click();
    await app.viewer.waitForAsset(second);
  });

  test('going back to a deleted photo shows the folder', async ({ page, data, app, logger }) => {
    const [first, second] = [newPhoto('a.jpg'), newPhoto('b.jpg')];
    data.addAssets([first, second]);
    await mockFolders(page, data);
    await page.goto(Route.folders({ path: '/Familia/Boda' }));
    await app.timeline.thumbnail(first).click();
    await app.viewer.waitForAsset(first);
    await page.getByRole('button', { name: 'Delete from folder' }).click();
    await app.dialogButton('Delete 1').click();
    await app.viewer.waitForAsset(second);

    await page.goBack();
    expect(logger.error).toHaveBeenCalledWith(/status of 400/);
    await expect(page).toHaveURL(Route.folders({ path: '/Familia/Boda' }));
    await expect(app.timeline.thumbnail(second)).toBeVisible();
    await expect(app.timeline.thumbnail(first)).toHaveCount(0);
  });

  test('they leave the search results when selected', async ({ page, data, app }) => {
    const [deleted, kept] = [newPhoto('a.jpg'), newPhoto('b.jpg')];
    data.addAssets([deleted, kept]);
    await mockFolders(page, data);
    await page.goto(Route.search({ originalFileName: 'jpg' }));
    await app.timeline.select(deleted);
    await openDialog(page);
    await app.dialogButton('Delete 1').click();
    await expect(app.timeline.thumbnail(deleted)).toHaveCount(0);
    await expect(app.timeline.thumbnail(kept)).toBeVisible();
  });

  test('the viewer closes after the last search result', async ({ page, data, app }) => {
    const only = newPhoto('a.jpg');
    data.addAssets([only]);
    await mockFolders(page, data);
    await page.goto(Route.search({ originalFileName: 'jpg' }));
    await app.timeline.thumbnail(only).click();
    await app.viewer.waitForAsset(only);
    await page.getByRole('button', { name: 'Delete from folder' }).click();
    await app.dialogButton('Delete 1').click();
    await expect(page).toHaveURL(/\/search\?/);
    await expect(app.timeline.thumbnail(only)).toHaveCount(0);
    await expect(page.getByText('no_results', { exact: true })).toBeVisible();
  });

  test('own photos keep the delete button of Immich', async ({ page, data, app }) => {
    const own = newPhoto('a.jpg', data.user.id);
    const shared = newPhoto('b.jpg');
    data.addAssets([own, shared]);
    await mockFolders(page, data);
    await page.goto(Route.folders({ path: '/Familia/Boda' }));
    const immich = page.getByRole('menuitem', { name: 'delete', exact: true });
    const ours = page.getByRole('menuitem', { name: 'Delete from folder' });

    await app.timeline.select(own);
    await page.getByLabel('menu', { exact: true }).click();
    await expect(immich).toBeVisible();
    await expect(ours).toHaveCount(0);
    await page.keyboard.press('Escape');
    await app.timeline.select(own);

    await app.timeline.select(shared);
    await page.getByLabel('menu', { exact: true }).click();
    await expect(ours).toBeVisible();
    await expect(immich).toHaveCount(0);
  });

  test('nobody else can', async ({ page, data, app }) => {
    data.user.isAdmin = false;
    const shared = newPhoto('a.jpg');
    data.addAssets([shared]);
    await mockFolders(page, data);
    await page.goto(Route.folders({ path: '/Familia/Boda' }));
    await app.timeline.select(shared);
    await page.getByLabel('menu', { exact: true }).click();
    await expect(page.getByRole('menuitem', { name: 'Move to folder' })).toHaveCount(0);
    await expect(page.getByRole('menuitem', { name: 'Delete from folder' })).toHaveCount(0);
  });
});
