// Next 16.2.10's CSS hot reload can finish after React has detached the old link.
// Element.remove() is safe for both attached and detached links on load or error.
module.exports = function safeCssReload(source) {
  return source.replace(/(\w+)\.parentNode\.removeChild\(\1\)/g, '$1.remove()');
};
