/** Stops user-entered text such as "=SUM(1)" from running as a spreadsheet formula. */
export const safeCsvText = (text: string) => /^[\s]*[=+@-]/.test(text) ? "'" + text : text;

export function toCsv(rows: Array<Array<string | number>>): string {
  return rows.map(row => row.map(value => '"' + String(value).replace(/"/g, '""') + '"').join(',')).join('\r\n');
}

export function downloadCsv(filename: string, csv: string) {
  // The leading byte-order mark makes Excel read the file as UTF-8.
  const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  try { link.click(); } finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
}
