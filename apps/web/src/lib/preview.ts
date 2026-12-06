export function previewSandbox(url: string, appOrigin: string) {
  const base = "allow-scripts allow-forms allow-popups";
  return new URL(url, appOrigin).origin === appOrigin ? base : `${base} allow-same-origin`;
}
