declare module "*.bin" {
  /** Where the file is: in the sources, or inside the built agent. */
  const path: string;
  export default path;
}
