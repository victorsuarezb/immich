export const ACT_AS_HEADER = 'x-folder-permissions-owner';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

const METADATA_FIELDS = ['description', 'dateTimeOriginal', 'latitude', 'longitude', 'rating'];

type DelegatedRoute = {
  method: string[];
  path: RegExp;
  fields: string[];
  assetIds?: (body: any, path: string) => string[];
  faceIds?: (body: any, path: string) => string[];
  personIds?: (body: any, path: string) => string[];
  check?: (body: any) => string | undefined;
  /** Also open to an API key of the administrator, for the tool that finds people in videos */
  adminKey?: boolean;
};

const lastSegment = (path: string) => [path.split('/').at(-1)!];
const asList = (value: unknown) => (typeof value === 'string' ? [value] : []);

export const DELEGATED_ROUTES: DelegatedRoute[] = [
  {
    method: ['PATCH', 'PUT'],
    path: new RegExp(`^/api/assets/(${UUID})$`, 'i'),
    fields: METADATA_FIELDS,
    assetIds: (_body, path) => lastSegment(path),
  },
  {
    method: ['PATCH', 'PUT'],
    path: /^\/api\/assets$/,
    fields: ['ids', 'dateTimeRelative', 'timeZone', ...METADATA_FIELDS],
    assetIds: (body) => (Array.isArray(body?.ids) ? body.ids.map(String) : []),
  },
  {
    method: ['PUT'],
    path: new RegExp(`^/api/faces/(${UUID})$`, 'i'),
    fields: ['id'],
    faceIds: (body) => asList(body?.id),
    personIds: (_body, path) => lastSegment(path),
  },
  {
    method: ['DELETE'],
    path: new RegExp(`^/api/faces/(${UUID})$`, 'i'),
    fields: ['force'],
    faceIds: (_body, path) => lastSegment(path),
    check: (body) => (body?.force === true ? 'Faces in shared folders can only be removed, not erased' : undefined),
    adminKey: true,
  },
  {
    method: ['POST'],
    path: /^\/api\/faces$/,
    fields: ['assetId', 'personId', 'imageWidth', 'imageHeight', 'x', 'y', 'width', 'height'],
    assetIds: (body) => asList(body?.assetId),
    personIds: (body) => asList(body?.personId),
    adminKey: true,
  },
  {
    method: ['POST'],
    path: /^\/api\/people$/,
    fields: ['name', 'birthDate'],
  },
];

export type DelegationRequest = {
  method: string;
  path: string;
  body: unknown;
  header: string | string[] | undefined;
};

export type DelegationDecision =
  | { type: 'none' }
  | { type: 'reject'; reason: string }
  | { type: 'delegate'; ownerId: string; assetIds: string[]; faceIds: string[]; personIds: string[] };

export const decideDelegation = (
  request: DelegationRequest,
  {
    isSession,
    isAdminKey = false,
    editableOwnerIds,
  }: { isSession: boolean; isAdminKey?: boolean; editableOwnerIds: Set<string> },
): DelegationDecision => {
  if (request.header === undefined) {
    return { type: 'none' };
  }

  const ownerId = Array.isArray(request.header) ? request.header[0] : request.header;
  if (!ownerId || !new RegExp(`^${UUID}$`, 'i').test(ownerId)) {
    return { type: 'reject', reason: 'Invalid folder owner' };
  }

  const route = DELEGATED_ROUTES.find(
    (candidate) => candidate.method.includes(request.method.toUpperCase()) && candidate.path.test(request.path),
  );
  if (!isSession && !(isAdminKey && route?.adminKey)) {
    return { type: 'reject', reason: 'Folder editing is only available when signed in' };
  }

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

  const problem = route.check?.(body);
  if (problem) {
    return { type: 'reject', reason: problem };
  }

  return {
    type: 'delegate',
    ownerId,
    assetIds: route.assetIds?.(body, request.path) ?? [],
    faceIds: route.faceIds?.(body, request.path) ?? [],
    personIds: route.personIds?.(body, request.path) ?? [],
  };
};

/** The album whose cover is the only thing that a request changes */
export const getCoverAlbum = ({ method, path, body }: Pick<DelegationRequest, 'method' | 'path' | 'body'>) => {
  const album = new RegExp(`^/api/albums/(${UUID})$`, 'i').exec(path);
  if (!album || !['PATCH', 'PUT'].includes(method.toUpperCase()) || !body || typeof body !== 'object') {
    return;
  }
  const fields = Object.entries(body).filter(([, value]) => value !== undefined);
  const isCover = fields.length === 1 && fields[0][0] === 'albumThumbnailAssetId' && typeof fields[0][1] === 'string';
  return isCover ? album[1].toLowerCase() : undefined;
};

export type NameChange = { personId: string; personal: boolean };

const isNameChange = (item: unknown) => {
  if (!item || typeof item !== 'object') {
    return false;
  }
  const { name, birthDate } = item as Record<string, unknown>;
  return name !== undefined || birthDate !== undefined;
};

const isPersonal = (item: unknown) => (item as Record<string, unknown>).userId !== undefined;

export const getNameChanges = ({ method, path, body }: Pick<DelegationRequest, 'method' | 'path' | 'body'>) => {
  const verb = method.toUpperCase();
  const single = new RegExp(`^/api/people/(${UUID})$`, 'i').exec(path);
  if (single && (verb === 'PATCH' || verb === 'PUT')) {
    return isNameChange(body) ? [{ personId: single[1].toLowerCase(), personal: isPersonal(body) }] : [];
  }
  if (path === '/api/people' && verb === 'PUT') {
    const people = (body as { people?: unknown } | undefined)?.people;
    if (!Array.isArray(people)) {
      return [];
    }
    return people
      .filter((item) => isNameChange(item) && typeof item.id === 'string' && new RegExp(`^${UUID}$`, 'i').test(item.id))
      .slice(0, 100)
      .map((item) => ({ personId: String(item.id).toLowerCase(), personal: isPersonal(item) }));
  }
  return [];
};

export type PictureChange = { personId: string; assetId: string };

/** People whose featured photo a request changes, and the photo it comes from */
export const getPictureChanges = ({
  method,
  path,
  body,
}: Pick<DelegationRequest, 'method' | 'path' | 'body'>): PictureChange[] => {
  const verb = method.toUpperCase();
  const isId = (id: unknown): id is string => typeof id === 'string' && new RegExp(`^${UUID}$`, 'i').test(id);
  const getChange = (id: unknown, item: unknown) => {
    const assetId = (item as Record<string, unknown> | undefined)?.featureFaceAssetId;
    return isId(id) && isId(assetId) ? [{ personId: id.toLowerCase(), assetId: assetId.toLowerCase() }] : [];
  };
  const single = new RegExp(`^/api/people/(${UUID})$`, 'i').exec(path);
  if (single && (verb === 'PATCH' || verb === 'PUT')) {
    return getChange(single[1], body);
  }
  const people = (body as { people?: unknown } | undefined)?.people;
  if (path !== '/api/people' || verb !== 'PUT' || !Array.isArray(people)) {
    return [];
  }
  return people.flatMap((item) => getChange(item?.id, item));
};

export const getMergeIds = ({ method, path, body }: Pick<DelegationRequest, 'method' | 'path' | 'body'>) => {
  if (method.toUpperCase() !== 'POST') {
    return;
  }
  const ids = (body as { ids?: unknown } | undefined)?.ids;
  const list = Array.isArray(ids) ? ids.map(String) : [];
  if (/^\/api\/people\/merge$/i.test(path)) {
    return list;
  }
  const legacy = new RegExp(`^/api/people/(${UUID})/merge$`, 'i').exec(path);
  return legacy ? [legacy[1].toLowerCase(), ...list] : undefined;
};
