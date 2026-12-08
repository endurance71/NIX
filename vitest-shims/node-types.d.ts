// Unit tests run in Node (vitest) and use node:sqlite, Buffer and other Node APIs.
// TypeScript 6 no longer loads every @types package by default, and Vitest 5 stopped
// pulling the Node types in, so they are referenced here once for the whole project.
/// <reference types="node" />
