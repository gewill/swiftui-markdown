// iOS 14 and macOS 11 are supported, and WebKit before iOS 15.4 lacks what the
// packages expect. This has to be imported first.
if (!Object.hasOwn) Object.hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
if (!Array.prototype.at) {
  Object.defineProperty(Array.prototype, 'at', {
    configurable: true,
    writable: true,
    value: function at(index) {
      const place = Math.trunc(index) || 0;
      return this[place < 0 ? this.length + place : place];
    }
  });
}
