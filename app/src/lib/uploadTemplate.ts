import type { Gas } from "@/models/analysis.types";

/** Column header used for the gas reading in the uploaded file. */
export const GAS_COLUMN: Record<Gas, string> = { SO2: "SO2_col_density", CH4: "CH4_XCH4", CO2: "co2", H2S: "h2s" };

/** Weather columns. CO2 takes the four short names; SO2, CH4, and H2S take the longer set (the last three are optional). */
const CO2_WEATHER = ["temperature", "ws", "pressure", "precipitation"];
const FULL_WEATHER = ["temperature_C", "wind_speed_ms", "pressure_hPa", "precipitation_mm", "relative_humidity_pct", "solar_radiation_MJm2", "soil_moisture_m3m3"];

export const uploadColumns = (gas: Gas): string[] => ["date", GAS_COLUMN[gas], ...(gas === "CO2" ? CO2_WEATHER : FULL_WEATHER)];

export const isWeekly = (gas: Gas) => gas === "CH4";

export function uploadRequirements(gas: Gas): string {
  if (gas === "CO2") {
    return "One file with a date column, the gas reading, and temperature, wind speed, pressure and precipitation. Daily records (hourly is averaged to daily); at least 205 days.";
  }
  if (gas === "CH4") {
    return "One file with a date column, CH₄ (XCH4, ppb), temperature, wind speed, pressure and precipitation (relative humidity, solar radiation and soil moisture are optional but improve the model). Weekly records, or daily records that are averaged to weeks for you; at least 104 weeks.";
  }
  if (gas === "H2S") {
    return "One file with a date column, H₂S concentration, temperature, wind speed, pressure and precipitation (relative humidity, solar radiation and soil moisture are optional but improve the model). Daily records, at least 180 days.";
  }
  // SO2
  return "One file with a date column, SO₂ column density, temperature, wind speed, pressure and precipitation (relative humidity, solar radiation and soil moisture are optional but improve the model). Daily records, at least 180 days.";
}

/** Builds a tiny example CSV so researchers can see the exact headers expected. */
export function templateCsv(gas: Gas): string {
  const example: Record<Gas, string[]> = {
    CO2: ["412.4", "412.9", "413.1"],
    CH4: ["1902.3", "1903.1", "1901.8"],
    SO2: ["0.000112", "0.000098", "0.000105"],
    H2S: ["0.000042", "0.000038", "0.000045"],
  };
  const dates = isWeekly(gas) ? ["2024-01-07", "2024-01-14", "2024-01-21"] : ["2024-01-01", "2024-01-02", "2024-01-03"];
  const weather = gas === "CO2" ? ["21.5", "3.2", "845.1", "0.0"] : ["21.5", "3.2", "845.1", "0.0", "62", "18.4", "0.27"];
  const rows = dates.map((d, i) => [d, example[gas][i], ...weather].join(","));
  return [uploadColumns(gas).join(","), ...rows].join("\n") + "\n";
}

export function downloadTemplate(gas: Gas): void {
  const blob = new Blob([templateCsv(gas)], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${gas.toLowerCase()}-upload-template.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
