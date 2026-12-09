export const ACT_AS_HEADER = 'x-folder-permissions-owner';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

const METADATA_FIELDS = ['description', 'dateTimeOriginal', 'latitude', 'longitude', 'rating'];

type DelegatedRoute = {
  method: string[];
  path: RegExp;
  fields: string[];
  assetIds: (body: any, path: string) => string[];
};

export const DELEGATED_ROUTES: DelegatedRoute[] = [
  {
    method: ['PATCH', 'PUT'],
    path: new RegExp(`^/api/assets/(${UUID})$`, 'i'),
    fields: METADATA_FIELDS,
    assetIds: (_body, path) => [path.split('/').at(-1)!],
  },
  {
    method: ['PATCH', 'PUT'],
    path: /^\/api\/assets$/,
    fields: ['ids', 'dateTimeRelative', 'timeZone', ...METADATA_FIELDS],
    assetIds: (body) => (Array.isArray(body?.ids) ? body.ids.map(String) : []),
  },
];

export type DelegationRequest = {
  method: string;
  path: string;
  body: unknown;
  header: string | string[] | undefined;
};

export type DelegationDecision =
  { type: 'none' } | { type: 'reject'; reason: string } | { type: 'delegate'; ownerId: string; assetIds: string[] };

export const decideDelegation = (
  request: DelegationRequest,
  { isSession, editableOwnerIds }: { isSession: boolean; editableOwnerIds: Set<string> },
): DelegationDecision => {
  if (request.header === undefined) {
    return { type: 'none' };
  }

  const ownerId = Array.isArray(request.header) ? request.header[0] : request.header;
  if (!ownerId || !new RegExp(`^${UUID}$`, 'i').test(ownerId)) {
    return { type: 'reject', reason: 'Invalid folder owner' };
  }

  if (!isSession) {
    return { type: 'reject', reason: 'Folder editing is only available when signed in' };
  }

  const route = DELEGATED_ROUTES.find(
    (candidate) => candidate.method.includes(request.method.toUpperCase()) && candidate.path.test(request.path),
  );
  if (!route) {
    return { type: 'reject', reason: 'This action is not available for shared folders' };
  }

  if (!editableOwnerIds.has(ownerId)) {
    return { type: 'reject', reason: 'You cannot edit this folder' };
  }

  const body = request.body && typeof request.body === 'object' ? (request.body as Record<string, unknown>) : {};
  const forbidden = Object.keys(body).filter((key) => body[key] !== undefined && !route.fields.includes(key));
  if (forbidden.length > 0) {
    return { type: 'reject', reason: `These changes are not allowed in shared folders: ${forbidden.join(', ')}` };
  }

  return { type: 'delegate', ownerId, assetIds: route.assetIds(body, request.path) };
};
