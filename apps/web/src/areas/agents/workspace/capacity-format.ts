/* Memory amounts and running counts in the capacity dialog. */
export const mb = (value: number) => (value >= 1024 ? `${(value / 1024).toFixed(1)} GB` : `${value} MB`);

/* "2 running, using 1.4 GB": running reads the same for one or many workspaces. */
export const runningUsing = (count: number, usedMb: number) => `${count} running, using ${mb(usedMb)}`;
