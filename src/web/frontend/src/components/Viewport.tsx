import { Grid, OrbitControls } from "@react-three/drei";
import { Canvas } from "@react-three/fiber";
import { Suspense } from "react";
import * as THREE from "three";
import { useRobotStore } from "../store/robotStore";
import JointReadout from "./JointReadout";
import RobotModel from "./RobotModel";
import { useJointDrag } from "./useJointDrag";

function Scene({ beginDrag }: { beginDrag: ReturnType<typeof useJointDrag> }) {
  const dragging = useRobotStore((s) => s.dragging);

  return (
    <>
      <hemisphereLight args={["#c8d4e4", "#1a1d22", 1.15]} />
      <directionalLight position={[3, -4, 6]} intensity={1.6} castShadow />
      <directionalLight position={[-4, 3, 2]} intensity={0.45} />
      <ambientLight intensity={0.25} />

      {/* Ground grid on the world XY plane (Z-up), z = 0. */}
      <Grid
        rotation={[Math.PI / 2, 0, 0]}
        infiniteGrid
        cellSize={0.1}
        cellThickness={0.6}
        cellColor="#242a33"
        sectionSize={0.5}
        sectionThickness={1}
        sectionColor="#39414d"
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
    <div className="absolute inset-0 bg-[#0c0e12]">
      <Canvas
        shadows
        dpr={[1, 2]}
        gl={{ antialias: true }}
        camera={{ position: [2.2, -2.6, 1.5], fov: 38, near: 0.01, far: 100, up: [0, 0, 1] }}
        onCreated={({ camera, scene }) => {
          // MuJoCo is Z-up; orient the camera rather than rotating the model.
          camera.up.set(0, 0, 1);
          camera.lookAt(0, 0, 0.75);
          scene.background = new THREE.Color("#0c0e12");
        }}
        onPointerMissed={() => useRobotStore.getState().selectJoint(null)}
      >
        <Scene beginDrag={beginDrag} />
      </Canvas>
      <JointReadout />
    </div>
  );
}
