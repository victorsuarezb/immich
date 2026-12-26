import { getFolderViewTarget } from '#lib/folder-permissions/folder-view.ts';
import { TreeNode } from '#lib/utils/tree-utils.ts';

describe('getFolderViewTarget', () => {
  const paths = ['Familia', 'Familia/Bodas/1978', 'Familia/Bodas/1990', 'Familia/Viajes/Italia/Roma', 'Personal/Casa'];

  it.each([
    ['Familia', 'Familia'],
    ['Familia/Bodas', 'Familia/Bodas'],
    ['Familia/Bodas/1978', 'Familia/Bodas/1978'],
    ['Familia/Viajes', 'Familia/Viajes/Italia/Roma'],
    ['Familia/Viajes/Italia', 'Familia/Viajes/Italia/Roma'],
    ['Personal', 'Personal/Casa'],
    ['Familia/Vacía', null],
    ['Familia/Bod', null],
  ])('opens %s in %s', (path, expected) => {
    expect(getFolderViewTarget(TreeNode.fromPaths(paths), path)).toBe(expected);

    if (expected) {
      const shown = TreeNode.fromPaths(paths);
      shown.collapse();
      expect(shown.traverse(expected).path).toBe(expected);
    }
  });
});
