declare module "leveldown" {
    const LevelDOWN: new (location: string) => any;
    export default LevelDOWN;
}

declare module "snarkjs" {
    export const groth16: any;
}
