export const VIDEO_LAYOUTS: Record<string, [number, number]>;
export type VideoOptions = { layout?: string; width?: number; height?: number; fps?: number; start?: number; duration?: number; format?: string; fit?: string; helpers?: boolean; turntable?: boolean };
export function videoOptions(input?: VideoOptions, defaultDuration?: number): Required<VideoOptions> & { frames: number; encodedDuration: number };
