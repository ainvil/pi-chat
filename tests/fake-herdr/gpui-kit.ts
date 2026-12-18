import { element } from "./element.ts";

export class View {}
export const div = () => element("div");
export const svg = (path: string) => element("svg", path);
export const image = (path: string) => element("image", path);
