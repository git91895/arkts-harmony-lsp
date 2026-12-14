// The upstream package exports the compiled language through bindings/node.
// This shim keeps the historical `{ ArkTS }` export shape used by the server.
const binding = require("node-gyp-build")(require("path").join(__dirname, ".."));
module.exports = binding;
module.exports.default = binding;
module.exports.ArkTS = binding;
