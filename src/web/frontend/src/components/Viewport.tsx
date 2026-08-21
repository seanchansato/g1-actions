import { Grid, OrbitControls } from "@react-three/drei";
import { Canvas } from "@react-three/fiber";
import { Suspense } from "react";
import * as THREE from "three";
import { useRobotStore } from "../store/robotStore";
import { useThemeStore, type Theme } from "../store/theme";
import JointReadout from "./JointReadout";
import RobotModel from "./RobotModel";
import { useJointDrag } from "./useJointDrag";

/**
 * three.js can't read CSS custom properties, so the scene palette is mirrored
 * here. Keep the `dark` column in sync with --scene-* in src/index.css.
 */
const SCENE: Record<
  Theme,
  {
    background: string;
    gridCell: string;
    gridSection: string;
    hemiSky: string;
    hemiGround: string;
    hemiIntensity: number;
    ambient: number;
    keyLight: number;
    fillLight: number;
  }
> = {
  dark: {
    background: "#0c0e12",
    gridCell: "#242a33",
    gridSection: "#39414d",
    hemiSky: "#c8d4e4",
    hemiGround: "#1a1d22",
    hemiIntensity: 1.15,
    ambient: 0.25,
    keyLight: 1.6,
    fillLight: 0.45,
  },
  light: {
    background: "#dde1e8",
    gridCell: "#c6cdd7",
    gridSection: "#99a3b1",
    hemiSky: "#ffffff",
    hemiGround: "#c4cbd6",
    hemiIntensity: 1.0,
    ambient: 0.45,
    keyLight: 1.35,
    fillLight: 0.4,
  },
};

function Scene({ beginDrag }: { beginDrag: ReturnType<typeof useJointDrag> }) {
  const dragging = useRobotStore((s) => s.dragging);
  const theme = useThemeStore((s) => s.theme);
  const c = SCENE[theme];

  return (
    <>
      {/* Declarative so the theme switch takes effect without a reload. */}
      <color attach="background" args={[c.background]} />

      <hemisphereLight args={[c.hemiSky, c.hemiGround, c.hemiIntensity]} />
      <directionalLight position={[3, -4, 6]} intensity={c.keyLight} castShadow />
      <directionalLight position={[-4, 3, 2]} intensity={c.fillLight} />
      <ambientLight intensity={c.ambient} />

      {/* Ground grid on the world XY plane (Z-up), z = 0. */}
      <Grid
        rotation={[Math.PI / 2, 0, 0]}
        infiniteGrid
        cellSize={0.1}
        cellThickness={0.6}
        cellColor={c.gridCell}
        sectionSize={0.5}
        sectionThickness={1}
        sectionColor={c.gridSection}
        fadeDistance={16}
        fadeStrength={1.4}
        side={THREE.DoubleSide}
      />

      <Suspense fallback={null}>
        <RobotModel beginDrag={beginDrag} />
      </Suspense>

      <OrbitControls
        makeDefault
        enabled={!dragging}
        target={[0, 0, 0.75]}
        enableDamping
        dampingFactor={0.12}
        minDistance={0.4}
        maxDistance={12}
      />
    </>
  );
}

export default function Viewport() {
  const beginDrag = useJointDrag();

  return (
    <div className="absolute inset-0 bg-[var(--scene-bg)]">
      <Canvas
        shadows
        dpr={[1, 2]}
        gl={{ antialias: true }}
        camera={{ position: [2.2, -2.6, 1.5], fov: 38, near: 0.01, far: 100, up: [0, 0, 1] }}
        onCreated={({ camera }) => {
          // MuJoCo is Z-up; orient the camera rather than rotating the model.
          camera.up.set(0, 0, 1);
          camera.lookAt(0, 0, 0.75);
        }}
        onPointerMissed={() => useRobotStore.getState().selectJoint(null)}
      >
        <Scene beginDrag={beginDrag} />
      </Canvas>
      <JointReadout />
    </div>
  );
}
