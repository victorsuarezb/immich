import { beforeEach, describe, expect, it } from 'vitest';
import { JobName } from 'src/enum.js';
import { getUnitEmail } from 'src/folder-permissions/applier-plan.js';
import { FolderPermissionsService } from 'src/folder-permissions/folder-permissions.service.js';
import { ServiceMocks, newTestService } from 'test/utils.js';

const table = `
root: /mnt/nas
units:
  Familia:
    groups:
      cercana: view
groups:
  cercana: [padre@x.com]
`;

const admin = { id: 'admin', email: 'victor@x.com', isAdmin: true, clusterGroupId: 'cg-admin' };
const padre = { id: 'padre', email: 'padre@x.com', isAdmin: false, clusterGroupId: 'cg-padre' };
const unitEmail = getUnitEmail({ path: 'Familia' });

describe(FolderPermissionsService.name, () => {
  let sut: FolderPermissionsService;
  let mocks: ServiceMocks;

  beforeEach(() => {
    ({ sut, mocks } = newTestService(FolderPermissionsService));
  });

  it('applies nothing when the table is invalid', async () => {
    mocks.storage.readFile.mockResolvedValue(Buffer.from('units:\n  ../x:\n'));

    const result = await sut.apply();

    expect(result.applied).toBe(false);
    expect(result.errors).toEqual(['units: "../x" is not a valid folder path']);
    expect(mocks.user.getList).not.toHaveBeenCalled();
  });

  it('is off without a permission table', async () => {
    mocks.storage.checkFileExists.mockResolvedValue(false);

    await sut.onConfigInit();

    expect(mocks.cron.create).not.toHaveBeenCalled();
  });

  it('creates the unit account, its library and the partner share', async () => {
    mocks.storage.readFile.mockResolvedValue(Buffer.from(table));
    mocks.user.getList.mockResolvedValue([admin, padre] as any);
    mocks.library.getAll.mockResolvedValue([]);
    mocks.partner.getAll.mockResolvedValue([]);
    mocks.user.getAdmin.mockResolvedValue(admin as any);
    mocks.user.getAdminIds.mockResolvedValue(['admin']);
    mocks.user.getByEmail.mockResolvedValue(undefined);
    mocks.clusterGroup.create.mockResolvedValue({ id: 'cg-new' } as any);
    mocks.user.create.mockResolvedValue({ id: 'unit', email: unitEmail, clusterGroupId: 'cg-new' } as any);
    mocks.user.update.mockResolvedValue({} as any);
    mocks.person.reassignCluster.mockResolvedValue();
    mocks.library.create.mockResolvedValue({ id: 'library' } as any);
    mocks.partner.create.mockResolvedValue({} as any);
    mocks.personUser.createAllForOwner.mockResolvedValue([]);

    const result = await sut.apply();

    expect(result.errors).toEqual([]);
    expect(mocks.user.create).toHaveBeenCalledWith(
      expect.objectContaining({ email: unitEmail, name: 'Carpeta: Familia', isAdmin: false }),
    );
    expect(mocks.user.update).toHaveBeenCalledWith('unit', { clusterGroupId: 'cg-admin' });
    expect(mocks.user.update).toHaveBeenCalledWith('padre', { clusterGroupId: 'cg-admin' });
    expect(mocks.library.create).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId: 'unit', name: 'Familia', importPaths: ['/mnt/nas/Familia'] }),
    );
    expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.LibrarySyncFilesQueueAll, data: { id: 'library' } });
    expect(mocks.partner.create).toHaveBeenCalledWith({ sharedById: 'unit', sharedWithId: 'padre', inTimeline: true });
    expect(mocks.partner.create).toHaveBeenCalledWith({ sharedById: 'unit', sharedWithId: 'admin', inTimeline: true });
  });

  it('keeps going when one action fails', async () => {
    mocks.storage.readFile.mockResolvedValue(Buffer.from(table));
    mocks.user.getList.mockResolvedValue([admin, padre] as any);
    mocks.library.getAll.mockResolvedValue([]);
    mocks.partner.getAll.mockResolvedValue([]);
    mocks.user.getAdmin.mockResolvedValue(undefined);
    mocks.user.getByEmail.mockResolvedValue(undefined);
    mocks.user.update.mockResolvedValue({} as any);
    mocks.person.reassignCluster.mockResolvedValue();

    const result = await sut.apply();

    expect(result.applied).toBe(false);
    expect(result.errors).toContain('create account for Familia failed: no administrator');
    expect(mocks.user.update).toHaveBeenCalledWith('padre', { clusterGroupId: 'cg-admin' });
  });
});
