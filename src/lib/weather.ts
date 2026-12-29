/** Weather reports saved in older conversations. LM Code no longer fetches new ones. */
export interface WeatherReport {
  fetchedAt: string;
  cached?: boolean;
  temperatureUnit: 'celsius' | 'fahrenheit';
  sourceUrl: string;
  observedAt: string;
  timezone: string;
  units: { temperature: '°C'; windSpeed: 'km/h'; humidity: '%'; precipitationProbability: '%' };
  location: { name: string; region?: string; country?: string; latitude: number; longitude: number };
  current: { temperatureC: number; apparentTemperatureC: number; humidityPercent: number; windKph: number; weatherCode?: number; precipitationMm?: number };
  hourly: Array<{time: string; temperatureC: number; apparentTemperatureC: number; precipitationProbabilityPercent: number; humidityPercent: number; windKph: number; weatherCode: number}>;
  forecast: Array<{date: string; minC: number; maxC: number; precipitationProbabilityPercent: number}>;
}
export const weatherTemperature = (celsius: number, unit: WeatherReport['temperatureUnit']) => unit === 'fahrenheit' ? celsius * 9 / 5 + 32 : celsius;
export function weatherCondition(code?: number): string {
  if (code === 0) return 'Clear sky';
  if (code !== undefined && code >= 1 && code <= 3) return ['Mainly clear', 'Partly cloudy', 'Overcast'][code - 1];
  if (code === 45 || code === 48) return 'Fog';
  if (code !== undefined && code >= 51 && code <= 57) return 'Drizzle';
  if (code !== undefined && code >= 61 && code <= 67) return 'Rain';
  if (code !== undefined && code >= 71 && code <= 77) return 'Snow';
  if (code !== undefined && code >= 80 && code <= 82) return 'Rain showers';
  if (code === 85 || code === 86) return 'Snow showers';
  if (code === 95 || code === 96 || code === 99) return 'Thunderstorm';
  return 'Conditions unavailable';
}
