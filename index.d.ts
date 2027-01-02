// SPDX-License-Identifier: MIT
/** 1071.engine unified types. Module internals are plain-JSON contracts;
 *  namespaces below expose known entry points, extra keys allowed. */
export type Vec3=[number,number,number];
export type Box=[number,number,number,number,number,number];
export interface InputCommand{seq:number;tick:number;subTick?:number;moveX:number;moveZ:number;yaw:number;pitch:number;buttons?:Record<string,boolean>;viewTick?:number;[k:string]:unknown}
export interface ModuleApi{version?:string;VERSION?:string;[k:string]:any}
export declare const version:string;
export declare const VERSION:string;
export declare const tick:ModuleApi;
export declare const visibility:ModuleApi;
export declare const footfall:ModuleApi;
export declare const weapons:ModuleApi;
export declare const match:ModuleApi;
export declare const controller:ModuleApi;
export declare const bots:ModuleApi;
export declare const lobby:ModuleApi;
export declare const gore:ModuleApi;
export declare const world:ModuleApi;
declare const _default:{version:string;VERSION:string;tick:ModuleApi;visibility:ModuleApi;footfall:ModuleApi;weapons:ModuleApi;match:ModuleApi;controller:ModuleApi;bots:ModuleApi;lobby:ModuleApi;gore:ModuleApi;world:ModuleApi};
export default _default;
