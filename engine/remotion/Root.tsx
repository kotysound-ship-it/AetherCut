import React from "react";
import { Composition } from "remotion";
import "./fonts";
import { Short, shortDefaults } from "./Short";
import { TestCard, testCardSchemaDefaults } from "./TestCard";

// 1080×1920, 30fps (CLAUDE.md §6)
export const Root: React.FC = () => (
  <>
    <Composition
      id="TestCard"
      component={TestCard}
      width={1080}
      height={1920}
      fps={30}
      durationInFrames={150}
      defaultProps={testCardSchemaDefaults}
    />
    <Composition
      id="Short"
      component={Short}
      width={1080}
      height={1920}
      fps={30}
      durationInFrames={150}
      defaultProps={shortDefaults}
      // 영상 길이는 나레이션 길이로 정해진다.
      calculateMetadata={({ props }) => ({ durationInFrames: Math.ceil(props.totalSeconds * 30) })}
    />
  </>
);
