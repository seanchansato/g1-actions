/**
 * Minimal MJCF (MuJoCo XML) reader.
 *
 * Only what the viewport needs: the kinematic tree under <worldbody>, the hinge
 * joint of each body, and the *visual* mesh geoms (group="1" contype="0").
 * Nothing about the robot is hardcoded — everything is read from the XML.
 *
 * Frame convention (MuJoCo, Z-up):
 *   bodyWorld = parentWorld . T(body.pos) . R(body.quat) . R(joint.axis, q)
 * i.e. the static body quat is applied first, then the joint rotation, and the
 * body's geoms and child bodies live inside that joint frame.
 * MJCF quaternions are ordered (w, x, y, z).
 */

export type Vec3 = [number, number, number];
/** MJCF order: w, x, y, z. */
export type QuatWXYZ = [number, number, number, number];

export interface MjGeom {
  /** Mesh asset name (also the STL basename in public/meshes/). */
  mesh: string;
  /** Resolved file name from <asset><mesh file="..."/>. */
  file: string;
  pos: Vec3;
  quat: QuatWXYZ;
  rgba: [number, number, number, number];
}

export interface MjJoint {
  /** MJCF joint name, e.g. "left_knee_joint". */
  name: string;
  axis: Vec3;
  range: [number, number] | null;
}

export interface MjBody {
  name: string;
  pos: Vec3;
  quat: QuatWXYZ;
  /** The single hinge joint owned by this body, if any. */
  joint: MjJoint | null;
  geoms: MjGeom[];
  children: MjBody[];
}

export interface MjModel {
  /** Root body of the worldbody tree (the pelvis). */
  root: MjBody;
  /** Every body keyed by name, for quick lookups. */
  bodies: Record<string, MjBody>;
  /** Unique mesh file names referenced by visual geoms. */
  meshFiles: string[];
  timestep: number;
}

const ZERO3: Vec3 = [0, 0, 0];
const IDENTITY_QUAT: QuatWXYZ = [1, 0, 0, 0];

function nums(raw: string | null): number[] | null {
  if (raw == null) return null;
  const parts = raw.trim().split(/\s+/).filter(Boolean).map(Number);
  return parts.some(Number.isNaN) ? null : parts;
}

function vec3(el: Element, attr: string, fallback: Vec3): Vec3 {
  const v = nums(el.getAttribute(attr));
  return v && v.length >= 3 ? [v[0], v[1], v[2]] : fallback;
}

function quat(el: Element, attr: string, fallback: QuatWXYZ): QuatWXYZ {
  const v = nums(el.getAttribute(attr));
  return v && v.length >= 4 ? [v[0], v[1], v[2], v[3]] : fallback;
}

function rgba(el: Element): [number, number, number, number] {
  const v = nums(el.getAttribute("rgba"));
  return v && v.length >= 4 ? [v[0], v[1], v[2], v[3]] : [0.7, 0.7, 0.7, 1];
}

/** Visual geoms are mesh geoms in render group 1 with collision disabled. */
function isVisualMeshGeom(g: Element): boolean {
  return (
    g.getAttribute("type") === "mesh" &&
    g.getAttribute("group") === "1" &&
    g.getAttribute("contype") === "0" &&
    !!g.getAttribute("mesh")
  );
}

function directChildren(el: Element, tag: string): Element[] {
  return Array.from(el.children).filter((c) => c.tagName === tag);
}

function parseBody(el: Element, meshAssets: Record<string, string>, used: Set<string>): MjBody {
  const geoms: MjGeom[] = [];
  for (const g of directChildren(el, "geom")) {
    if (!isVisualMeshGeom(g)) continue;
    const mesh = g.getAttribute("mesh") as string;
    const file = meshAssets[mesh] ?? `${mesh}.STL`;
    used.add(file);
    geoms.push({
      mesh,
      file,
      pos: vec3(g, "pos", ZERO3),
      quat: quat(g, "quat", IDENTITY_QUAT),
      rgba: rgba(g),
    });
  }

  // MJCF allows several joints per body; this model uses at most one hinge.
  let joint: MjJoint | null = null;
  const jEl = directChildren(el, "joint")[0];
  if (jEl) {
    const type = jEl.getAttribute("type");
    if (type === null || type === "hinge") {
      const r = nums(jEl.getAttribute("range"));
      joint = {
        name: jEl.getAttribute("name") ?? "",
        axis: vec3(jEl, "axis", [0, 0, 1]),
        range: r && r.length >= 2 ? [r[0], r[1]] : null,
      };
    }
  }

  return {
    name: el.getAttribute("name") ?? "",
    pos: vec3(el, "pos", ZERO3),
    quat: quat(el, "quat", IDENTITY_QUAT),
    joint,
    geoms,
    children: directChildren(el, "body").map((c) => parseBody(c, meshAssets, used)),
  };
}

function indexBodies(body: MjBody, out: Record<string, MjBody>): void {
  out[body.name] = body;
  for (const c of body.children) indexBodies(c, out);
}

export function parseMjcf(xml: string): MjModel {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const err = doc.querySelector("parsererror");
  if (err) throw new Error("Failed to parse MJCF XML");

  const meshAssets: Record<string, string> = {};
  for (const m of Array.from(doc.querySelectorAll("asset > mesh"))) {
    const name = m.getAttribute("name");
    if (!name) continue;
    meshAssets[name] = m.getAttribute("file") ?? `${name}.STL`;
  }

  const worldbody = doc.querySelector("worldbody");
  if (!worldbody) throw new Error("MJCF has no <worldbody>");
  const rootEl = directChildren(worldbody, "body")[0];
  if (!rootEl) throw new Error("MJCF <worldbody> has no root body");

  const used = new Set<string>();
  const root = parseBody(rootEl, meshAssets, used);

  const bodies: Record<string, MjBody> = {};
  indexBodies(root, bodies);

  const timestep = Number(doc.querySelector("option")?.getAttribute("timestep") ?? 0.001);

  return { root, bodies, meshFiles: Array.from(used), timestep };
}

/** URL for a mesh file served out of public/meshes/. */
export function meshUrl(file: string): string {
  return `/meshes/${file}`;
}
