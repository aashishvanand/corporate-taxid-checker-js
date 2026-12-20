const path = require('path');

module.exports = {
    target: 'web',
    entry: './src/index.ts',
    mode: 'production',
    experiments: {
        outputModule: true,
    },
    output: {
        filename: 'corporate-taxid-checker.mjs',
        path: path.resolve(__dirname, 'dist'),
        library: {
            type: 'module',
        },
        chunkFormat: 'module',
    },
    resolve: {
        fallback: {
            fs: false,
            path: require.resolve('path-browserify'),
        },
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
