export type PhoneCutoutStyle = "dynamic-island" | "notch" | "classic" | "ipad";

export interface PhoneHardwareSpec {
  id: string;
  label: string;
  /** Logical portrait width in CSS/pt units (e.g. 402 for iPhone 17 Pro). */
  width: number;
  /** Logical portrait height in CSS/pt units (e.g. 874 for iPhone 17 Pro). */
  height: number;
  /** Screen corner radius in px at typical desktop stage height (~680px). */
  screenRadiusPx: number;
  /** Horizontal bezel thickness in px. */
  bezelX: number;
  /** Vertical bezel thickness in px (larger on Touch ID / classic phones). */
  bezelY: number;
  cutout: PhoneCutoutStyle;
  hasHomeIndicator: boolean;
  hasHomeButton: boolean;
}

const SPEC_BY_PRODUCT_TYPE: Record<string, PhoneHardwareSpec> = {
  // iPhone 17 series (2025/2026)
  "iPhone18,1": {
    id: "iphone-17-pro",
    label: "iPhone 17 Pro",
    width: 402,
    height: 874,
    screenRadiusPx: 36,
    bezelX: 7,
    bezelY: 7,
    cutout: "dynamic-island",
    hasHomeIndicator: true,
    hasHomeButton: false,
  },
  "iPhone18,2": {
    id: "iphone-17-pro-max",
    label: "iPhone 17 Pro Max",
    width: 440,
    height: 956,
    screenRadiusPx: 36,
    bezelX: 7,
    bezelY: 7,
    cutout: "dynamic-island",
    hasHomeIndicator: true,
    hasHomeButton: false,
  },
  "iPhone18,3": {
    id: "iphone-17",
    label: "iPhone 17",
    width: 402,
    height: 874,
    screenRadiusPx: 35,
    bezelX: 8,
    bezelY: 8,
    cutout: "dynamic-island",
    hasHomeIndicator: true,
    hasHomeButton: false,
  },
  "iPhone18,4": {
    id: "iphone-17-air",
    label: "iPhone 17 Air",
    width: 420,
    height: 912,
    screenRadiusPx: 35,
    bezelX: 7,
    bezelY: 7,
    cutout: "dynamic-island",
    hasHomeIndicator: true,
    hasHomeButton: false,
  },

  // iPhone 16 series
  "iPhone17,1": {
    id: "iphone-16-pro",
    label: "iPhone 16 Pro",
    width: 402,
    height: 874,
    screenRadiusPx: 36,
    bezelX: 7,
    bezelY: 7,
    cutout: "dynamic-island",
    hasHomeIndicator: true,
    hasHomeButton: false,
  },
  "iPhone17,2": {
    id: "iphone-16-pro-max",
    label: "iPhone 16 Pro Max",
    width: 440,
    height: 956,
    screenRadiusPx: 36,
    bezelX: 7,
    bezelY: 7,
    cutout: "dynamic-island",
    hasHomeIndicator: true,
    hasHomeButton: false,
  },
  "iPhone17,3": {
    id: "iphone-16",
    label: "iPhone 16",
    width: 393,
    height: 852,
    screenRadiusPx: 34,
    bezelX: 9,
    bezelY: 9,
    cutout: "dynamic-island",
    hasHomeIndicator: true,
    hasHomeButton: false,
  },
  "iPhone17,4": {
    id: "iphone-16-plus",
    label: "iPhone 16 Plus",
    width: 430,
    height: 932,
    screenRadiusPx: 34,
    bezelX: 9,
    bezelY: 9,
    cutout: "dynamic-island",
    hasHomeIndicator: true,
    hasHomeButton: false,
  },
  "iPhone17,5": {
    id: "iphone-16e",
    label: "iPhone 16e",
    width: 390,
    height: 844,
    screenRadiusPx: 32,
    bezelX: 10,
    bezelY: 10,
    cutout: "notch",
    hasHomeIndicator: true,
    hasHomeButton: false,
  },

  // iPhone 15 series
  "iPhone16,1": {
    id: "iphone-15-pro",
    label: "iPhone 15 Pro",
    width: 393,
    height: 852,
    screenRadiusPx: 34,
    bezelX: 8,
    bezelY: 8,
    cutout: "dynamic-island",
    hasHomeIndicator: true,
    hasHomeButton: false,
  },
  "iPhone16,2": {
    id: "iphone-15-pro-max",
    label: "iPhone 15 Pro Max",
    width: 430,
    height: 932,
    screenRadiusPx: 34,
    bezelX: 8,
    bezelY: 8,
    cutout: "dynamic-island",
    hasHomeIndicator: true,
    hasHomeButton: false,
  },
  "iPhone15,4": {
    id: "iphone-15",
    label: "iPhone 15",
    width: 393,
    height: 852,
    screenRadiusPx: 33,
    bezelX: 9,
    bezelY: 9,
    cutout: "dynamic-island",
    hasHomeIndicator: true,
    hasHomeButton: false,
  },
  "iPhone15,5": {
    id: "iphone-15-plus",
    label: "iPhone 15 Plus",
    width: 430,
    height: 932,
    screenRadiusPx: 33,
    bezelX: 9,
    bezelY: 9,
    cutout: "dynamic-island",
    hasHomeIndicator: true,
    hasHomeButton: false,
  },

  // iPhone 14 series
  "iPhone15,2": {
    id: "iphone-14-pro",
    label: "iPhone 14 Pro",
    width: 393,
    height: 852,
    screenRadiusPx: 33,
    bezelX: 9,
    bezelY: 9,
    cutout: "dynamic-island",
    hasHomeIndicator: true,
    hasHomeButton: false,
  },
  "iPhone15,3": {
    id: "iphone-14-pro-max",
    label: "iPhone 14 Pro Max",
    width: 430,
    height: 932,
    screenRadiusPx: 33,
    bezelX: 9,
    bezelY: 9,
    cutout: "dynamic-island",
    hasHomeIndicator: true,
    hasHomeButton: false,
  },
  "iPhone14,7": {
    id: "iphone-14",
    label: "iPhone 14",
    width: 390,
    height: 844,
    screenRadiusPx: 31,
    bezelX: 10,
    bezelY: 10,
    cutout: "notch",
    hasHomeIndicator: true,
    hasHomeButton: false,
  },
  "iPhone14,8": {
    id: "iphone-14-plus",
    label: "iPhone 14 Plus",
    width: 428,
    height: 926,
    screenRadiusPx: 31,
    bezelX: 10,
    bezelY: 10,
    cutout: "notch",
    hasHomeIndicator: true,
    hasHomeButton: false,
  },

  // iPhone 13 / 12 series
  "iPhone14,2": {
    id: "iphone-13-pro",
    label: "iPhone 13 Pro",
    width: 390,
    height: 844,
    screenRadiusPx: 31,
    bezelX: 10,
    bezelY: 10,
    cutout: "notch",
    hasHomeIndicator: true,
    hasHomeButton: false,
  },
  "iPhone14,3": {
    id: "iphone-13-pro-max",
    label: "iPhone 13 Pro Max",
    width: 428,
    height: 926,
    screenRadiusPx: 31,
    bezelX: 10,
    bezelY: 10,
    cutout: "notch",
    hasHomeIndicator: true,
    hasHomeButton: false,
  },
  "iPhone14,4": {
    id: "iphone-13-mini",
    label: "iPhone 13 mini",
    width: 375,
    height: 812,
    screenRadiusPx: 30,
    bezelX: 10,
    bezelY: 10,
    cutout: "notch",
    hasHomeIndicator: true,
    hasHomeButton: false,
  },
  "iPhone14,5": {
    id: "iphone-13",
    label: "iPhone 13",
    width: 390,
    height: 844,
    screenRadiusPx: 31,
    bezelX: 10,
    bezelY: 10,
    cutout: "notch",
    hasHomeIndicator: true,
    hasHomeButton: false,
  },
  "iPhone13,1": {
    id: "iphone-12-mini",
    label: "iPhone 12 mini",
    width: 375,
    height: 812,
    screenRadiusPx: 30,
    bezelX: 10,
    bezelY: 10,
    cutout: "notch",
    hasHomeIndicator: true,
    hasHomeButton: false,
  },
  "iPhone13,2": {
    id: "iphone-12",
    label: "iPhone 12",
    width: 390,
    height: 844,
    screenRadiusPx: 31,
    bezelX: 10,
    bezelY: 10,
    cutout: "notch",
    hasHomeIndicator: true,
    hasHomeButton: false,
  },
  "iPhone13,3": {
    id: "iphone-12-pro",
    label: "iPhone 12 Pro",
    width: 390,
    height: 844,
    screenRadiusPx: 31,
    bezelX: 10,
    bezelY: 10,
    cutout: "notch",
    hasHomeIndicator: true,
    hasHomeButton: false,
  },
  "iPhone13,4": {
    id: "iphone-12-pro-max",
    label: "iPhone 12 Pro Max",
    width: 428,
    height: 926,
    screenRadiusPx: 31,
    bezelX: 10,
    bezelY: 10,
    cutout: "notch",
    hasHomeIndicator: true,
    hasHomeButton: false,
  },

  // iPhone SE (2nd / 3rd gen) & classic 16:9 home-button models
  "iPhone14,6": {
    id: "iphone-se-3",
    label: "iPhone SE",
    width: 375,
    height: 667,
    screenRadiusPx: 2,
    bezelX: 12,
    bezelY: 44,
    cutout: "classic",
    hasHomeIndicator: false,
    hasHomeButton: true,
  },
  "iPhone12,8": {
    id: "iphone-se-2",
    label: "iPhone SE",
    width: 375,
    height: 667,
    screenRadiusPx: 2,
    bezelX: 12,
    bezelY: 44,
    cutout: "classic",
    hasHomeIndicator: false,
    hasHomeButton: true,
  },
};

const DEFAULT_MODERN_SPEC: PhoneHardwareSpec = {
  id: "iphone-modern",
  label: "iPhone",
  width: 393,
  height: 852,
  screenRadiusPx: 33,
  bezelX: 9,
  bezelY: 9,
  cutout: "dynamic-island",
  hasHomeIndicator: true,
  hasHomeButton: false,
};

function matchByModelName(model?: string | null): PhoneHardwareSpec | undefined {
  if (!model) return undefined;
  const low = model.toLowerCase();
  if (low.includes("ipad")) {
    return {
      id: "ipad",
      label: model,
      width: 834,
      height: 1194,
      screenRadiusPx: 18,
      bezelX: 14,
      bezelY: 14,
      cutout: "ipad",
      hasHomeIndicator: true,
      hasHomeButton: false,
    };
  }
  if (low.includes("17 pro max")) return SPEC_BY_PRODUCT_TYPE["iPhone18,2"];
  if (low.includes("17 pro")) return SPEC_BY_PRODUCT_TYPE["iPhone18,1"];
  if (low.includes("17 air")) return SPEC_BY_PRODUCT_TYPE["iPhone18,4"];
  if (low.includes("17")) return SPEC_BY_PRODUCT_TYPE["iPhone18,3"];
  if (low.includes("16 pro max")) return SPEC_BY_PRODUCT_TYPE["iPhone17,2"];
  if (low.includes("16 pro")) return SPEC_BY_PRODUCT_TYPE["iPhone17,1"];
  if (low.includes("16 plus")) return SPEC_BY_PRODUCT_TYPE["iPhone17,4"];
  if (low.includes("16e")) return SPEC_BY_PRODUCT_TYPE["iPhone17,5"];
  if (low.includes("16")) return SPEC_BY_PRODUCT_TYPE["iPhone17,3"];
  if (low.includes("15 pro max")) return SPEC_BY_PRODUCT_TYPE["iPhone16,2"];
  if (low.includes("15 pro")) return SPEC_BY_PRODUCT_TYPE["iPhone16,1"];
  if (low.includes("15 plus")) return SPEC_BY_PRODUCT_TYPE["iPhone15,5"];
  if (low.includes("15")) return SPEC_BY_PRODUCT_TYPE["iPhone15,4"];
  if (low.includes("14 pro max")) return SPEC_BY_PRODUCT_TYPE["iPhone15,3"];
  if (low.includes("14 pro")) return SPEC_BY_PRODUCT_TYPE["iPhone15,2"];
  if (low.includes("14 plus")) return SPEC_BY_PRODUCT_TYPE["iPhone14,8"];
  if (low.includes("14")) return SPEC_BY_PRODUCT_TYPE["iPhone14,7"];
  if (low.includes("13 pro max") || low.includes("12 pro max")) {
    return SPEC_BY_PRODUCT_TYPE["iPhone14,3"];
  }
  if (low.includes("mini")) return SPEC_BY_PRODUCT_TYPE["iPhone14,4"];
  if (low.includes("13") || low.includes("12")) return SPEC_BY_PRODUCT_TYPE["iPhone14,5"];
  if (low.includes("se") || low.includes("iphone 8") || low.includes("iphone 7")) {
    return SPEC_BY_PRODUCT_TYPE["iPhone14,6"];
  }
  return undefined;
}

export interface ResolvedPhoneGeometry {
  spec: PhoneHardwareSpec;
  /** True rendered aspect-ratio width (prefers live naturalWidth > reported screenWidth > model spec). */
  aspectWidth: number;
  /** True rendered aspect-ratio height (prefers live naturalHeight > reported screenHeight > model spec). */
  aspectHeight: number;
  /** Logical screen width in pt for display badge (e.g. 402). */
  logicalWidth: number;
  /** Logical screen height in pt for display badge (e.g. 874). */
  logicalHeight: number;
  isLandscape: boolean;
}

export function resolvePhoneGeometry(opts: {
  productType?: string | null;
  model?: string | null;
  screenWidth?: number | null;
  screenHeight?: number | null;
  liveNaturalWidth?: number | null;
  liveNaturalHeight?: number | null;
}): ResolvedPhoneGeometry {
  const byProduct = opts.productType ? SPEC_BY_PRODUCT_TYPE[opts.productType] : undefined;
  const spec = byProduct || matchByModelName(opts.model) || DEFAULT_MODERN_SPEC;

  const logicalWidth =
    opts.screenWidth && opts.screenWidth > 100 ? Math.round(opts.screenWidth) : spec.width;
  const logicalHeight =
    opts.screenHeight && opts.screenHeight > 100 ? Math.round(opts.screenHeight) : spec.height;

  const hasLiveDims =
    Boolean(opts.liveNaturalWidth && opts.liveNaturalHeight) &&
    (opts.liveNaturalWidth ?? 0) > 40 &&
    (opts.liveNaturalHeight ?? 0) > 40;

  const aspectWidth = hasLiveDims ? opts.liveNaturalWidth! : logicalWidth;
  const aspectHeight = hasLiveDims ? opts.liveNaturalHeight! : logicalHeight;
  const isLandscape = aspectWidth > aspectHeight;

  return {
    spec,
    aspectWidth,
    aspectHeight,
    logicalWidth,
    logicalHeight,
    isLandscape,
  };
}
