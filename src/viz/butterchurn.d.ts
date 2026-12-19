// The parts of butterchurn 2.6.7 and butterchurn-presets 2.4.7 the frame uses (ADR-520). Neither
// ships types. A preset is data whose equations butterchurn compiles with `new Function`, which is
// why both run only here, under the frame's own CSP.
declare module 'butterchurn' {
  export interface AudioLevels {
    timeByteArray: Uint8Array;
    timeByteArrayL: Uint8Array;
    timeByteArrayR: Uint8Array;
  }
  export interface Visualizer {
    loadPreset(preset: object, blendSeconds: number): void;
    setRendererSize(width: number, height: number): void;
    /** With `audioLevels` it reads no AudioContext; `elapsedTime` is seconds since the last. */
    render(opts: { audioLevels: AudioLevels; elapsedTime: number }): void;
  }
  /**
   * A webpack bundle exporting `{ __esModule, default }`; under the package's `"type": "module"`
   * the bundler hands the whole `module.exports` over as the default import.
   */
  const butterchurn: {
    default: {
      /** A null context makes no analysers: levels always come with `render`. */
      createVisualizer(
        context: null,
        canvas: HTMLCanvasElement,
        opts: { width: number; height: number; pixelRatio?: number; textureRatio?: number },
      ): Visualizer;
    };
  };
  // eslint-disable-next-line no-restricted-syntax -- the package's own default export
  export default butterchurn;
}

declare module 'butterchurn-presets' {
  const presets: { getPresets(): Record<string, object> };
  // eslint-disable-next-line no-restricted-syntax -- the package's own default export
  export default presets;
}
