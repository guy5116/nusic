// Token-only colors: raw color literals are allowed only in token files (CLAUDE.md conventions).
const rawColorFunctions = [
  'rgb',
  'rgba',
  'hsl',
  'hsla',
  'hwb',
  'lab',
  'lch',
  'oklab',
  'oklch',
  'color',
];

export default {
  extends: ['stylelint-config-standard'],
  rules: {
    'color-no-hex': true,
    'color-named': 'never',
    'function-disallowed-list': rawColorFunctions,
    'selector-class-pattern': [
      '^[a-z][a-zA-Z0-9]*$',
      { message: 'CSS Module classes are camelCase' },
    ],
    'selector-pseudo-class-no-unknown': [true, { ignorePseudoClasses: ['global'] }],
    'custom-property-pattern': null,
    // Type sizes come from the scale in tokens.css (THEMING.md), so themes can change them.
    'declaration-property-value-allowed-list': [
      { 'font-size': ['/^var\\(--(font|icon)-size-/', 'inherit'] },
      { message: 'Use a --font-size-* or --icon-size-* token' },
    ],
    // Motion comes from the --dur-* and --ease-* tokens too (phase-7 §7.5), so themes and the
    // motion setting reach every transition and animation.
    'declaration-property-value-disallowed-list': [
      {
        '/^(transition|animation)/': [
          /(^|[\s,(])[\d.]+m?s\b/,
          /(^|[\s,])(linear|ease|ease-in|ease-out|ease-in-out|step-start|step-end)($|[\s,])/,
          /(cubic-bezier|steps|linear)\(/,
        ],
      },
      { message: 'Use a --dur-* or --ease-* token' },
    ],
    'value-keyword-case': [
      'lower',
      {
        ignoreProperties: ['font-family', '--font-ui', '--font-display', '--font-mono'],
      },
    ],
  },
  overrides: [
    {
      files: ['**/tokens.css', '**/themes/**/*.css'],
      // Token files keep the spec's OKLCH notation: oklch(0.17 0.010 60).
      rules: {
        'color-no-hex': null,
        'color-named': null,
        'function-disallowed-list': null,
        'lightness-notation': null,
        'hue-degree-notation': null,
        'number-max-precision': null,
        'declaration-property-value-allowed-list': null,
      },
    },
  ],
};
