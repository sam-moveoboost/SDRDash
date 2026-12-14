// Today's date in the UK as YYYY-MM-DD (dates compare as strings)
export function ukToday(now = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(now));
}
