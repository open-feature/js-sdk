import { isObject, isString, objectOrUndefined, stringOrUndefined } from '../src/type-guards';

describe('type-guards', () => {
  describe('isObject', () => {
    it('should return true for plain objects and arrays', () => {
      expect(isObject({})).toBe(true);
      expect(isObject({ key: 'value' })).toBe(true);
      expect(isObject([])).toBe(true);
    });

    it('should return false for null and primitives', () => {
      expect(isObject(null)).toBe(false);
      expect(isObject(undefined)).toBe(false);
      expect(isObject('string')).toBe(false);
      expect(isObject(123)).toBe(false);
      expect(isObject(true)).toBe(false);
    });
  });

  describe('objectOrUndefined', () => {
    it('should return the object for non-null objects', () => {
      const obj = { a: 1 };
      expect(objectOrUndefined(obj)).toBe(obj);
    });

    it('should return undefined for null and primitives', () => {
      expect(objectOrUndefined(null)).toBeUndefined();
      expect(objectOrUndefined(undefined)).toBeUndefined();
      expect(objectOrUndefined('string')).toBeUndefined();
      expect(objectOrUndefined(42)).toBeUndefined();
    });
  });

  describe('isString and stringOrUndefined', () => {
    it('should distinguish strings from non-strings', () => {
      expect(isString('abc')).toBe(true);
      expect(isString(null)).toBe(false);
      expect(stringOrUndefined('abc')).toBe('abc');
      expect(stringOrUndefined(null)).toBeUndefined();
    });
  });
});
