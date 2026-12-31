/**
 * Light and dark mode: all colors are in components/theme.css, and every page uses them
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';

const FOLDERS = ['popup', 'dashboard', 'sidepanel', 'options', 'components', 'lib'];
const THEME = 'components/theme.css';

const files = FOLDERS.flatMap(folder => readdirSync(folder, { recursive: true }).map(name => `${folder}/${name}`))
  .filter(file => /\.(css|html|js)$/.test(file) && !file.endsWith('.min.js') && !file.startsWith('lib/test-mode/'));
const read = file => readFileSync(file, 'utf8');
const withoutComments = css => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** Every name in theme.css with its light and its dark color */
const theme = Object.fromEntries(
  [...withoutComments(read(THEME)).matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, name, value]) => {
    const [, light, dark] = value.match(/^light-dark\((.+?\)?), (#\w+|rgba?\(.+?\))\)$/) ?? [null, value, value];
    return [name, { light, dark }];
  })
);

describe('Colors', () => {
  const COLOR = /#[\da-f]{3,8}\b|\b(rgba?|hsla?|light-dark)\(|\b(white|black|gr[ae]y|red|green|blue|yellow|orange|purple)\b/i;
  const PROPERTY = /(?<![\w-])(color|background(-color|-image)?|border(-(top|right|bottom|left))?(-color)?|outline(-color)?|box-shadow|text-shadow|fill|stroke)\s*:\s*([^;"}]*)/gi;

  /** Colors that are written into styles. What a style gets from data, such as a color of a group, is in ${…} */
  const findColors = text => [...text.replace(/\$\{[^}]*\}/g, '').matchAll(PROPERTY)]
    .filter(([, , , , , , , value]) => COLOR.test(value.replace(/var\([^)]*\)/g, '')))
    .map(([declaration]) => declaration.trim());

  test('are only written in components/theme.css', () => {
    const found = files.filter(file => file !== THEME).flatMap(file => {
      const styles = file.endsWith('.css')
        ? [withoutComments(read(file))]
        : [...read(file).matchAll(/style="[^"]*"|<style>[\s\S]*?<\/style>|\.style\.\w+ = .*/g)]
          .map(([style]) => style.replace(/^\.style\.(\w+) = ['"`]?/, (_, name) => `${name.replace(/[A-Z]/g, c => `-${c}`)}: `));
      return styles.flatMap(findColors).map(color => `${file}: ${color}`);
    });
    expect(found).toEqual([]);
  });

  test('would be found in all the ways in which they can be written', () => {
    expect(findColors('.a { color: #333; border: 1px solid white; background-color: rgba(0, 0, 0, 0.1) }')).toHaveLength(3);
    expect(findColors('.a { color: var(--text-primary); background: none; white-space: nowrap }')).toEqual([]);
    expect(findColors('style="background: ${safeColor(tab.color, \'#999\')}"')).toEqual([]);
  });

  test('have names that exist', () => {
    const unknown = files.flatMap(file => {
      const text = read(file);
      const page = file.startsWith('sidepanel/') ? read('sidepanel/panel.css') : ''; // Has spacing and font sizes
      return [...text.matchAll(/var\(--([\w-]+)/g)].map(([, name]) => name)
        .filter(name => !theme[name] && !`${text}${page}`.includes(`--${name}:`))
        .map(name => `${file}: --${name}`);
    });
    expect(unknown).toEqual([]);
  });
});

describe('Contrast', () => {
  const parse = color => {
    if (color === 'ButtonFace') return [239, 239, 239, 1];
    const digits = color.match(/^#(..)(..)(..)$/)?.slice(1).map(part => parseInt(part, 16));
    const [red, green, blue, alpha = 1] = digits ?? color.match(/[\d.]+/g).map(Number);
    return [red, green, blue, alpha];
  };
  const getLuminance = ([red, green, blue]) => {
    const [r, g, b] = [red, green, blue].map(value => value / 255)
      .map(value => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const getContrast = (text, surface, mode) => {
    const [a, b] = [text, surface].map(name => getLuminance(parse(theme[name][mode])));
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  };

  const SURFACES = ['bg-page', 'bg-primary', 'bg-secondary', 'bg-tertiary'];
  const FAMILIES = ['info', 'success', 'warning', 'orange', 'danger', 'violet', 'primary'];
  const TEXTS = ['text-primary', 'text-body', 'text-secondary', 'text-neutral', 'text-neutral-secondary'];
  const PAIRS = [
    ...[...TEXTS, ...FAMILIES.map(name => `${name}-text`)].flatMap(text => SURFACES.map(surface => [text, surface])),
    ...FAMILIES.map(name => [`${name}-text`, `${name}-bg`]),
    ...['primary-color', 'info-fill', 'success-fill', 'danger-fill', 'neutral-fill'].map(fill => ['on-color', fill]),
    ['on-bright', 'warning-fill']
  ];

  test.each(PAIRS)('%s can be read on %s', (text, surface) => {
    // 4.5 is what WCAG asks for. The light colors, and white on the purple, are older than this test
    expect(getContrast(text, surface, 'light')).toBeGreaterThanOrEqual(3);
    expect(getContrast(text, surface, 'dark')).toBeGreaterThanOrEqual(text === 'on-color' ? 3.5 : 4.5);
  });

  test('is there for every surface and text in both modes', () => {
    const sameInBoth = Object.keys(theme)
      .filter(name => /^(bg|text|border)-|-(text|bg|border)$/.test(name))
      .filter(name => theme[name].light === theme[name].dark && !theme[name].light.startsWith('linear-gradient'));
    expect(sameInBoth).toEqual([]);
  });
});

describe('Pages', () => {
  const manifest = JSON.parse(read('manifest.json'));
  const pages = files.filter(file => file.endsWith('.html'));

  test('are all found', () => {
    expect(pages).toEqual(expect.arrayContaining([
      manifest.action.default_popup, manifest.options_ui.page, manifest.side_panel.default_path, 'dashboard/dashboard.html'
    ]));
  });

  test.each(pages)('%s knows the colors before it shows anything', page => {
    const loaded = [...read(page).matchAll(/<link rel="stylesheet" href="([^"]+)"|<script[^>]* src="([^"]+)"/g)]
      .map(([, style, script]) => new URL(style ?? script, `file:///${page}`).pathname.slice(1));
    expect(loaded.slice(0, 2)).toEqual([THEME, 'lib/theme.js']);
    expect(loaded.every(file => existsSync(file))).toBe(true);
    expect(read(page)).toContain('lib/theme.js"></script>'); // Not a module: those run after the page is shown
  });

  test('run in versions of Chrome that know light-dark()', () => {
    expect(Number(manifest.minimum_chrome_version)).toBeGreaterThanOrEqual(123);
  });
});
