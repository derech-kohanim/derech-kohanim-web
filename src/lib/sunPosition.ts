/**
 * The sun's elevation above the horizon for a place and an instant, computed in the browser with
 * the NOAA low-precision solar equations (accurate to well under a minute of sunrise/sunset time,
 * far more than a day/night map switch needs). No network and no time zone: the instant is epoch
 * milliseconds. Mirrors the Android app's SunPosition.
 */

/**
 * The elevation at which the sun's upper edge touches the horizon, allowing for refraction.
 * The standard "official" sunrise/sunset altitude.
 */
export const SUNSET_ELEVATION_DEGREES = -0.833;

const MILLIS_PER_DAY = 86_400_000;
const UNIX_EPOCH_JULIAN_DAY = 2_440_587.5;
const J2000 = 2_451_545.0;

const rad = (degrees: number) => (degrees * Math.PI) / 180;
const deg = (radians: number) => (radians * 180) / Math.PI;
const positiveModulo = (value: number, modulus: number) =>
  value - modulus * Math.floor(value / modulus);

/** True between sunset and sunrise at `lat`, `lng` at `epochMillis`. */
export function isNight(lat: number, lng: number, epochMillis: number): boolean {
  return sunElevationDegrees(lat, lng, epochMillis) < SUNSET_ELEVATION_DEGREES;
}

/** The sun's geometric elevation in degrees (negative below the horizon). */
export function sunElevationDegrees(lat: number, lng: number, epochMillis: number): number {
  // Julian centuries since J2000.0.
  const julianDay = epochMillis / MILLIS_PER_DAY + UNIX_EPOCH_JULIAN_DAY;
  const t = (julianDay - J2000) / 36_525;

  const meanLongitude = positiveModulo(280.46646 + t * (36_000.76983 + t * 0.0003032), 360);
  const meanAnomaly = 357.52911 + t * (35_999.05029 - 0.0001537 * t);
  const eccentricity = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const m = rad(meanAnomaly);
  const centre =
    Math.sin(m) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
    Math.sin(2 * m) * (0.019993 - 0.000101 * t) +
    Math.sin(3 * m) * 0.000289;
  const trueLongitude = meanLongitude + centre;
  const omega = 125.04 - 1_934.136 * t;
  const apparentLongitude = trueLongitude - 0.00569 - 0.00478 * Math.sin(rad(omega));
  const meanObliquity =
    23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60;
  const obliquity = meanObliquity + 0.00256 * Math.cos(rad(omega));
  const declination = Math.asin(Math.sin(rad(obliquity)) * Math.sin(rad(apparentLongitude)));

  // Equation of time, in minutes.
  const y = Math.tan(rad(obliquity) / 2) ** 2;
  const l0 = rad(meanLongitude);
  const equationOfTime =
    4 *
    deg(
      y * Math.sin(2 * l0) -
        2 * eccentricity * Math.sin(m) +
        4 * eccentricity * y * Math.sin(m) * Math.cos(2 * l0) -
        0.5 * y * y * Math.sin(4 * l0) -
        1.25 * eccentricity * eccentricity * Math.sin(2 * m),
    );

  // True solar time at the longitude, then the hour angle.
  const minutesOfDayUtc = positiveModulo(epochMillis, MILLIS_PER_DAY) / 60_000;
  const trueSolarMinutes = positiveModulo(minutesOfDayUtc + equationOfTime + 4 * lng, 1_440);
  const hourAngle = rad(trueSolarMinutes / 4 - 180);

  const latRad = rad(lat);
  const cosZenith =
    Math.sin(latRad) * Math.sin(declination) +
    Math.cos(latRad) * Math.cos(declination) * Math.cos(hourAngle);
  const zenith = Math.atan2(Math.sqrt(Math.max(0, 1 - cosZenith * cosZenith)), cosZenith);
  return 90 - deg(zenith);
}
