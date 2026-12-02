import React from "react";
import { Composition } from "remotion";
import { TestCard, testCardSchemaDefaults } from "./TestCard";

// 1080×1920, 30fps (CLAUDE.md §6)
export const Root: React.FC = () => (
  <Composition
    id="TestCard"
    component={TestCard}
    width={1080}
    height={1920}
    fps={30}
    durationInFrames={150}
    defaultProps={testCardSchemaDefaults}
  />
);
