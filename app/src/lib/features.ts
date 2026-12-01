import type { Gas } from "@/models/analysis.types";

/**
 * Feature switches for the ANN analysis. For now the ANN works from files the
 * user uploads (CO₂, SO₂ and CH₄). Flip these as the satellite pipeline and the
 * other gases' notebooks are integrated - nothing else needs to change.
 */
export const SATELLITE_ENABLED = false;
// H2S is upload-only (no satellite source). CO2, SO2, and CH4 all support upload;
// CO2 and SO2/CH4 follow different notebook pipelines but are both wired end-to-end.
export const ENABLED_GASES: Gas[] = ["CO2", "SO2", "CH4", "H2S"];
export const isGasEnabled = (g: Gas) => ENABLED_GASES.includes(g);
