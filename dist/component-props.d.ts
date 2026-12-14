import { TextDocument } from "vscode-languageserver-textdocument";
export type ComponentPropInfo = {
    /** Field name */
    name: string;
    /** Decorator name (Prop, Link, Param, Event, etc.) */
    decorator: string;
    /** Type annotation (best-effort extraction) */
    type: string;
    /** Whether the field has a default value */
    hasDefault: boolean;
    /** Whether this is a V2 component prop */
    isV2: boolean;
};
/**
 * Extract props (external API fields) from a component struct.
 * V1: @Prop, @Link, @Provide, @Consume
 * V2: @Param, @Event, @Provider, @Consumer
 */
export declare function getComponentProps(document: TextDocument, structName: string): ComponentPropInfo[];
