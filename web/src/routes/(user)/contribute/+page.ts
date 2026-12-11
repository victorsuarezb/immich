import { getFolderPermissionsText } from '#lib/folder-permissions/text.ts';
import { authenticate } from '#lib/utils/auth.ts';
import { getFormatter } from '#lib/utils/i18n.ts';
import { locale } from 'svelte-i18n';
import { get } from 'svelte/store';
import type { PageLoad } from './$types';

export const load = (async ({ url }) => {
  await authenticate(url);
  await getFormatter();

  return {
    meta: {
      title: getFolderPermissionsText(get(locale)).contribute_title,
    },
  };
}) satisfies PageLoad;
