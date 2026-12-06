import { z } from "zod";

/* android: platform values shared by the Apple and Android native paths. */
export const nativePlatform = z.enum(["ios", "macos", "android"]);
export type NativePlatform = z.infer<typeof nativePlatform>;

export const nativeDevice = z.object({
  udid: z.string().max(64),
  name: z.string().max(120),
  runtime: z.string().max(120),
  state: z.string().max(30),
  /* android: which native path owns this device ("ios" simulators, "android" AVDs). */
  platform: nativePlatform.optional(),
});
export const nativeBuildInput = z.object({
  cwd: z.string().max(400).optional(),
  project: z.string().max(400).optional(),
  scheme: z.string().max(120).optional(),
  platform: nativePlatform.optional(),
  device: z.string().max(64).optional(),
  configuration: z.string().max(80).optional(),
});
export const simulatorInput = z.object({
  platform: nativePlatform.optional(),
  action: z.enum([
    "screenshot",
    "describe",
    "tap",
    "swipe",
    "type",
    "button",
    "logs",
    "boot",
    "terminate",
    "launch",
    "stream",
  ]),
  device: z.string().max(64).optional(),
  id: z.string().max(200).optional(),
  label: z.string().max(200).optional(),
  x: z.number().nonnegative().max(10000).optional(),
  y: z.number().nonnegative().max(10000).optional(),
  toX: z.number().nonnegative().max(10000).optional(),
  toY: z.number().nonnegative().max(10000).optional(),
  duration: z.number().min(0.1).max(10).optional(),
  text: z.string().max(5000).optional(),
  /* android: "back" joins the iOS hardware buttons. */
  button: z.enum(["home", "lock", "side-button", "back"]).optional(),
  bundleId: z
    .string()
    .regex(/^[A-Za-z0-9.-]+$/)
    .max(200)
    .optional(),
});
const dimensions = z.object({ width: z.number().positive(), height: z.number().positive() });
export const nativeImage = z.object({
  image: z.string(),
  mimeType: z.string(),
  screen: dimensions,
  viewport: dimensions,
  url: z.string(),
});
export const nativeStream = z.object({
  port: z.number().int().min(1).max(65535),
  udid: z.string(),
  longPress: z.boolean().optional(),
});
export const simulatorResult = nativeImage.partial().extend({
  summary: z.string(),
  tree: z.string().optional(),
  device: nativeDevice.optional(),
  stream: nativeStream.nullable().optional(),
});
export const nativeBuildResult = z.object({
  status: z.enum(["succeeded", "failed"]),
  summary: z.string(),
  device: nativeDevice.optional(),
  image: nativeImage.optional(),
  output: z.array(z.string()).optional(),
});
export const nativeState = z.object({
  available: z.boolean(),
  message: z.string(),
  devices: z.array(nativeDevice),
  projects: z.array(
    z.object({
      path: z.string(),
      /* android: "gradle" joins the Xcode project kinds. */
      kind: z.enum(["project", "workspace", "package", "gradle"]),
      schemes: z.array(z.string()),
      platform: nativePlatform.optional(),
    }),
  ),
  build: z.object({
    status: z.enum(["idle", "running", "succeeded", "failed"]),
    summary: z.string(),
    lines: z.array(z.string()),
    id: z.string().optional(),
    platform: nativePlatform.optional(),
  }),
  stream: nativeStream.nullable(),
});
export type NativeDevice = z.infer<typeof nativeDevice>;
export type NativeBuildInput = z.infer<typeof nativeBuildInput>;
export type SimulatorInput = z.infer<typeof simulatorInput>;
export type SimulatorResult = z.infer<typeof simulatorResult>;
export type NativeImage = z.infer<typeof nativeImage>;
export type NativeBuildResult = z.infer<typeof nativeBuildResult>;
export type NativeState = z.infer<typeof nativeState>;
export const nativeBuildInputJsonSchema = z.toJSONSchema(nativeBuildInput, { target: "draft-7" });
export const simulatorInputJsonSchema = z.toJSONSchema(simulatorInput, { target: "draft-7" });
