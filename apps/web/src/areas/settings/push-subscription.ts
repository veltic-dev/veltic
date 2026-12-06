export const pushKeyBytes = (publicKey: string) =>
  Uint8Array.from(atob(publicKey.replace(/-/g, "+").replace(/_/g, "/")), (value) => value.charCodeAt(0));
export const samePushKey = (previous: ArrayBuffer, next: Uint8Array) =>
  previous.byteLength === next.length && new Uint8Array(previous).every((byte, index) => next[index] === byte);
export async function browserSubscription(manager: PushManager, key: Uint8Array<ArrayBuffer>) {
  let subscription = await manager.getSubscription();
  const previous = subscription?.options.applicationServerKey;
  if (subscription && previous && !samePushKey(previous, key)) {
    await subscription.unsubscribe();
    subscription = null;
  }
  subscription ??= await manager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const saved = subscription.toJSON();
  if (!saved.endpoint || !saved.keys?.p256dh || !saved.keys.auth) throw new Error("Subscription unavailable.");
  return { endpoint: saved.endpoint, keys: { p256dh: saved.keys.p256dh, auth: saved.keys.auth } };
}
