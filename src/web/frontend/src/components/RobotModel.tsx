import { useFrame, useLoader, type ThreeEvent } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { meshUrl, type MjBody, type QuatWXYZ, type Vec3 } from "../lib/mjcf";
import { getJointValue, useRobotStore } from "../store/robotStore";
import type { BeginDrag } from "./useJointDrag";

/** MJCF stores quaternions as (w,x,y,z); three.js wants (x,y,z,w). */
function toThreeQuat(q: QuatWXYZ): [number, number, number, number] {
  return [q[1], q[2], q[3], q[0]];
}

const SELECT_COLOR = "#38bdf8";

/** Rotation axis of the selected joint, drawn through the joint origin. */
function JointAxisGizmo({ axis }: { axis: Vec3 }) {
  const quaternion = useMemo(() => {
    const dir = new THREE.Vector3(axis[0], axis[1], axis[2]).normalize();
    // Cylinders/cones point along +Y by default.
    return new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
  }, [axis]);

  const len = 0.26;
  return (
    <group quaternion={quaternion} renderOrder={999}>
      <mesh>
        <cylinderGeometry args={[0.0022, 0.0022, len * 2, 8]} />
        <meshBasicMaterial color={SELECT_COLOR} depthTest={false} transparent opacity={0.95} />
      </mesh>
      {[1, -1].map((s) => (
        <mesh key={s} position={[0, s * len, 0]} rotation={[s > 0 ? 0 : Math.PI, 0, 0]}>
          <coneGeometry args={[0.012, 0.035, 12]} />
          <meshBasicMaterial color={SELECT_COLOR} depthTest={false} transparent opacity={0.95} />
        </mesh>
      ))}
    </group>
  );
}

interface BodyNodeProps {
  body: MjBody;
  geometries: Record<string, THREE.BufferGeometry>;
  jointNameToActuator: Record<string, string>;
  /** Joint owning this body's meshes if the body itself has none. */
  inheritedActuator: string | null;
  beginDrag: BeginDrag;
}

function BodyNode({
  body,
  geometries,
  jointNameToActuator,
  inheritedActuator,
  beginDrag,
}: BodyNodeProps) {
  const jointRef = useRef<THREE.Group>(null);

  const actuator = body.joint ? (jointNameToActuator[body.joint.name] ?? null) : null;
  const owner = actuator ?? inheritedActuator;

  const selected = useRobotStore((s) => owner !== null && s.selected === owner);

  const axisVec = useMemo(
    () =>
      body.joint
        ? new THREE.Vector3(...body.joint.axis).normalize()
        : new THREE.Vector3(0, 0, 1),
    [body.joint],
  );

  // Drive the joint frame straight from the store — no React re-render per value.
  useFrame(() => {
    if (!jointRef.current || !actuator) return;
    jointRef.current.quaternion.setFromAxisAngle(axisVec, getJointValue(actuator));
  });

  const handlePointerDown = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    if (owner) beginDrag(owner, e.clientX);
    else useRobotStore.getState().selectJoint(null);
  };

  return (
    <group position={body.pos} quaternion={toThreeQuat(body.quat)}>
      <group ref={jointRef}>
        {body.geoms.map((g, i) => {
          const geometry = geometries[g.file];
          if (!geometry) return null;
          // STLLoader flags binary STLs that embed per-face colors; those
          // override the MJCF rgba (which would tint them).
          const hasColors = (geometry as THREE.BufferGeometry & { hasColors?: boolean }).hasColors === true;
          return (
            <mesh
              key={`${g.mesh}-${i}`}
              geometry={geometry}
              position={g.pos}
              quaternion={toThreeQuat(g.quat)}
              castShadow
              receiveShadow
              onPointerDown={handlePointerDown}
              onPointerOver={(e) => {
                e.stopPropagation();
                document.body.style.cursor = owner ? "ew-resize" : "default";
              }}
              onPointerOut={() => {
                document.body.style.cursor = "default";
              }}
            >
              <meshStandardMaterial
                color={hasColors ? "#ffffff" : new THREE.Color(g.rgba[0], g.rgba[1], g.rgba[2])}
                vertexColors={hasColors}
                transparent={g.rgba[3] < 1}
                opacity={g.rgba[3]}
                metalness={0.28}
                roughness={0.55}
                emissive={selected ? SELECT_COLOR : "#000000"}
                emissiveIntensity={selected ? 0.5 : 0}
              />
            </mesh>
          );
        })}

        {selected && body.joint && <JointAxisGizmo axis={body.joint.axis} />}

        {body.children.map((child) => (
          <BodyNode
            key={child.name}
            body={child}
            geometries={geometries}
            jointNameToActuator={jointNameToActuator}
            inheritedActuator={owner}
            beginDrag={beginDrag}
          />
        ))}
      </group>
    </group>
  );
}

export default function RobotModel({ beginDrag }: { beginDrag: BeginDrag }) {
  const model = useRobotStore((s) => s.model);
  const jointNameToActuator = useRobotStore((s) => s.jointNameToActuator);

  const files = model?.meshFiles ?? [];
  const urls = useMemo(() => files.map(meshUrl), [files]);
  const loaded = useLoader(STLLoader, urls);

  const geometries = useMemo(() => {
    const map: Record<string, THREE.BufferGeometry> = {};
    files.forEach((f, i) => {
      const g = loaded[i];
      if (g) map[f] = g;
    });
    return map;
  }, [files, loaded]);

  if (!model) return null;

  return (
    <group>
      {/* Pelvis base frame reference triad (X red / Y green / Z blue). */}
      <group position={model.root.pos}>
        <axesHelper args={[0.22]} />
      </group>
      <BodyNode
        body={model.root}
        geometries={geometries}
        jointNameToActuator={jointNameToActuator}
        inheritedActuator={null}
        beginDrag={beginDrag}
      />
    </group>
  );
}
