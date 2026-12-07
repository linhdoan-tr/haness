import { useEffect, useRef, useState } from "react";

/**
 * useState whose value survives the component unmounting and remounting within
 * the same tab session — backed by sessionStorage. The Knowledge hub swaps its
 * sub-pages by mounting/unmounting them when you switch tabs, which would
 * otherwise discard anything typed into a filter or search box. This keeps that
 * input data across tab switches (and a reload) while the list data itself still
 * refetches fresh. Cleared when the browser tab is closed.
 */
export function usePersistedState<T>(key: string, initial: T): [T, (value: T | ((prev: T) => T)) => void] {
  const storageKey = `knowledge-draft:${key}`;
  const initialRef = useRef(initial);
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = sessionStorage.getItem(storageKey);
      return raw != null ? (JSON.parse(raw) as T) : initialRef.current;
    } catch {
      return initialRef.current;
    }
  });
  useEffect(() => {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(value));
    } catch {
      // Storage unavailable (private mode / quota) — fall back to in-memory only.
    }
  }, [storageKey, value]);
  return [value, setValue];
}
