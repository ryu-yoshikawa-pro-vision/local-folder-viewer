import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { lintConfig, LINT_PROFILES, LINT_RULES } from '../src/lint-profile.js';

const require = createRequire(import.meta.url);

// Generate exact permitted schema/options tuples using ESLint's own Node validator.
// No arbitrary configuration, plugins or inline directives are accepted in the browser.
export function lintBrowserBuildOptions(root) {
  const libDir = dirname(require.resolve('eslint/universal'));
  const ajvPath = resolve(libDir, 'shared/ajv.js');
  const createAjv = require(ajvPath);
  const records = new Map();
  require.cache[ajvPath].exports = (...args) => {
    const ajv = createAjv(...args);
    const compile = ajv.compile.bind(ajv);
    ajv.compile = (schema) => {
      const validator = compile(schema);
      const wrapped = (data) => {
        const input = JSON.stringify(data);
        const valid = validator(data);
        wrapped.errors = validator.errors;
        if (valid) records.set(JSON.stringify([schema, input]), JSON.stringify(data));
        return valid;
      };
      return wrapped;
    };
    return ajv;
  };
  try {
    const { Linter } = require('eslint/universal');
    for (const profile of Object.keys(LINT_PROFILES)) {
      const messages = new Linter({ cwd: '/' }).verify('', lintConfig(profile), { allowInlineConfig: false });
      if (messages.length) throw new Error('Lint profile validation failed: ' + profile);
    }
  } finally {
    require.cache[ajvPath].exports = createAjv;
  }
  if (!records.size) throw new Error('ESLint schema validation did not run');
  const adapter = `
    const records = new Map(${JSON.stringify([...records])});
    module.exports = () => ({
      compile(schema) {
        const validate = (data) => {
          const key = JSON.stringify([schema, JSON.stringify(data)]);
          if (!records.has(key)) throw new Error('Unvalidated ESLint rule options');
          data.splice(0, data.length, ...JSON.parse(records.get(key)));
          validate.errors = null;
          return true;
        };
        return validate;
      },
    });
  `;
  // ESLint's default rule index references every built-in. Bundle only the fixed
  // application's rules and verify each file matches the official registry.
  const ruleDir = resolve(libDir, 'rules');
  const registry = require(ruleDir);
  const ruleMap = Object.keys(LINT_RULES).map((id) => {
    if (!registry.has(id) || registry.get(id) !== require(resolve(ruleDir, id)))
      throw new Error('Unexpected ESLint rule mapping: ' + id);
    return `[${JSON.stringify(id)}, require(${JSON.stringify('./' + id)})]`;
  });
  return {
    alias: { 'node:path': 'path-browserify' },
    inject: [resolve(root, 'scripts/eslint-probe-process.mjs')],
    plugins: [
      {
        name: 'prevalidated-eslint-rule-options',
        setup(build) {
          let resolved = false;
          let rulesResolved = false;
          build.onLoad({ filter: /[\\/]eslint[\\/]lib[\\/]rules[\\/]index\.js$/ }, ({ path }) => {
            if (path !== resolve(ruleDir, 'index.js')) return undefined;
            rulesResolved = true;
            return { contents: `module.exports = new Map([${ruleMap.join(',')}]);`, resolveDir: ruleDir };
          });
          build.onResolve({ filter: /shared\/ajv$/ }, (args) => {
            if (args.importer !== resolve(libDir, 'config/config.js')) return undefined;
            resolved = true;
            return { path: 'fixed-rule-options', namespace: 'lfv-lint' };
          });
          build.onLoad({ filter: /.*/, namespace: 'lfv-lint' }, () => ({ contents: adapter, loader: 'js' }));
          build.onEnd(() => {
            if (!rulesResolved) throw new Error('ESLint rule registry not replaced; review upstream changes');
            if (!resolved) throw new Error('ESLint validation adapter not included; review upstream changes');
          });
        },
      },
    ],
  };
}
