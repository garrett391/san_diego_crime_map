// Number and date formatting. Dates are handled in UTC so a day number never shifts by timezone.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
  'September', 'October', 'November', 'December'];

export const int = (n) => Math.round(n).toLocaleString('en-US');

/** 0.154 -> "15%". The sign is carried by an arrow and a word, never by the number alone. */
export function pct(change) {
  if (change === null || !Number.isFinite(change)) return '–';
  const p = Math.abs(change) * 100;
  return `${p >= 0.5 ? p.toFixed(0) : '0'}%`;
}

export function date(d, { year = true } = {}) {
  const text = `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
  return year ? `${text}, ${d.getUTCFullYear()}` : text;
}

/** A rate per 1,000 residents: "41", and one decimal under ten ("3.8") so small rates still differ. */
export function rate(r) {
  if (r > 0 && r < 0.05) return 'under 0.1';
  return r >= 9.95 ? int(r) : r.toFixed(1);
}

/** 1 -> "1st", 22 -> "22nd", 113 -> "113th" */
export function ordinal(n) {
  const suffix = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th';
  return `${n}${suffix}`;
}

/** "17:05" -> "5:05 pm" */
export function clock(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

export function month(year, monthIndex, { long = false } = {}) {
  return `${(long ? MONTHS_LONG : MONTHS)[monthIndex]} ${year}`;
}

/** The calendar day a moment falls on by the reader's own clock, in the form date() takes. */
export function localDay(moment) {
  return new Date(Date.UTC(moment.getFullYear(), moment.getMonth(), moment.getDate()));
}

/** Minutes after midnight, as in a hood's tod: 1290 -> "9:30 pm" */
export const timeOfDay = (minutes) => clock(`${Math.floor(minutes / 60)}:${minutes % 60}`);

/** An hour of the day as a clock reading: 0 (or 24) "midnight", 12 "noon", 18 "6 pm"; bare drops am and pm. */
export function hour(h, { bare = false } = {}) {
  const hh = ((h % 24) + 24) % 24;
  if (hh === 0) return 'midnight';
  if (hh === 12) return 'noon';
  return bare ? String(hh % 12) : `${hh % 12} ${hh < 12 ? 'am' : 'pm'}`;
}

/** From one hour to another: "4–7 pm", "10 pm–1 am", "11 am–2 pm", "9 pm–midnight". */
export function hours(from, to) {
  const a = ((from % 24) + 24) % 24;
  const b = ((to % 24) + 24) % 24;
  const plain = (h) => h !== 0 && h !== 12;
  const sameHalf = plain(a) && plain(b) && a < b && (a < 12) === (b < 12);
  return `${hour(a, { bare: sameHalf })}–${hour(b)}`;
}
