export const windowKinds = ['ui', 'mini', 'engine', 'tasks'] as const;
export type WindowKind = (typeof windowKinds)[number];
