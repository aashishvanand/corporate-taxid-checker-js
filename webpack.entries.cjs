const path = require('path');

function makeConfig(name, entry, format) {
    const isEsm = format === 'esm';
    return {
        name: `${name}-${format}`,
        entry,
        target: 'node',
        mode: 'production',
        ...(isEsm ? { experiments: { outputModule: true } } : {}),
        output: {
            filename: isEsm ? `${name}.mjs` : `${name}.js`,
            path: path.resolve(__dirname, isEsm ? 'esm' : 'lib'),
            ...(isEsm
                ? { library: { type: 'module' }, chunkFormat: 'module' }
                : { libraryTarget: 'commonjs2' }),
        },
        resolve: {
            extensions: ['.ts', '.js', '.json'],
        },
        module: {
            rules: [
                {
                    test: /\.ts$/,
                    exclude: /node_modules/,
                    use: {
                        loader: 'swc-loader',
                    },
                },
            ],
        },
    };
}

module.exports = [
    makeConfig('offline', './src/offline.ts', 'cjs'),
    makeConfig('offline', './src/offline.ts', 'esm'),
    makeConfig('online', './src/online.ts', 'cjs'),
    makeConfig('online', './src/online.ts', 'esm'),
];
