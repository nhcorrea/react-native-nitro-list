/**
 * `@nhcorrea/react-native-nitro-list/template`
 *
 * Strictly typed, native-compilable React Native primitives (`Nitro.View`, `Nitro.Text`,
 * `Nitro.Image`, `Nitro.Pressable`, `Nitro.Gradient`, `Nitro.Path`, `Nitro.Draw`, `Nitro.Island`)
 * plus the zero-allocation `NitroDrawWriter` binary DisplayList encoder.
 *
 * - With `@nhcorrea/react-native-nitro-list/babel`: compiles directly into zero-JS native HWUI
 *   `RenderNode` / iOS `NLTemplateCanvasCell` templates at build time.
 * - Without Babel (Jest, Web, Expo Go, fallback): renders standard React Native primitives with
 *   identical layout & props so your code works everywhere out of the box.
 */

import React from 'react';
import {
  Image,
  Pressable,
  Text,
  View,
  type ImageSourcePropType,
  type ImageStyle,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';

import type {
  NativeTemplateAlign,
  NativeTemplateDragAxes,
  NativeTemplateFontWeight,
  NativeTemplateIslandHydrate,
  NativeTemplateJustify,
  NativeTemplateResizeMode,
  NativeTemplateTextAlign,
  NativeTemplateTextDecoration,
} from '../nativeTemplate';

export {
  DRAW_MODE_CLOSE,
  DRAW_MODE_FILL,
  DRAW_MODE_FILL_AND_STROKE,
  DRAW_MODE_STROKE,
  DRAW_OP_ARC,
  DRAW_OP_CIRCLE,
  DRAW_OP_CLIP_RRECT,
  DRAW_OP_FILL_COLOR,
  DRAW_OP_LINE,
  DRAW_OP_LINEAR_GRADIENT,
  DRAW_OP_OVAL,
  DRAW_OP_PATH,
  DRAW_OP_POLYLINE,
  DRAW_OP_RECT,
  DRAW_OP_RESTORE,
  DRAW_OP_RRECT,
  DRAW_OP_SAVE,
  DRAW_OP_STROKE_COLOR,
  DRAW_OP_TEXT,
  NITRO_DRAW_MAGIC,
  NitroDrawWriter,
  buildNitroDrawOps,
  parseDrawColor,
  type NitroDrawGradientStop,
} from './drawWriter';

export interface NitroBoxStyle {
  flexDirection?: 'column' | 'row';
  backgroundColor?: string;
  borderRadius?: number;
  borderTopLeftRadius?: number;
  borderTopRightRadius?: number;
  borderBottomRightRadius?: number;
  borderBottomLeftRadius?: number;
  borderCurve?: 'circular' | 'continuous';
  borderWidth?: number;
  borderColor?: string;
  borderTopWidth?: number;
  borderTopColor?: string;
  borderRightWidth?: number;
  borderRightColor?: string;
  borderBottomWidth?: number;
  borderBottomColor?: string;
  borderLeftWidth?: number;
  borderLeftColor?: string;
  shadowColor?: string;
  shadowOpacity?: number;
  shadowRadius?: number;
  shadowOffset?: {width: number; height: number};
  elevation?: number;
  overflow?: 'visible' | 'hidden';
  opacity?: number;
  padding?: number;
  paddingHorizontal?: number;
  paddingVertical?: number;
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  marginTop?: number;
  marginBottom?: number;
  marginLeft?: number;
  marginRight?: number;
  gap?: number;
  width?: number;
  height?: number;
  minWidth?: number;
  maxWidth?: number | `${number}%`;
  minHeight?: number;
  maxHeight?: number;
  aspectRatio?: number;
  flex?: number;
  flexShrink?: number;
  alignItems?: NativeTemplateAlign;
  alignSelf?: NativeTemplateAlign;
  justifyContent?: NativeTemplateJustify;
  position?: 'relative' | 'absolute';
  left?: number;
  top?: number;
  right?: number;
  bottom?: number;
  zIndex?: number;
}

export interface NitroTextStyle {
  fontSize?: number;
  fontWeight?: NativeTemplateFontWeight;
  fontFamily?: string;
  fontStyle?: 'normal' | 'italic';
  lineHeight?: number;
  letterSpacing?: number;
  textAlign?: NativeTemplateTextAlign;
  textDecorationLine?: NativeTemplateTextDecoration;
  color?: string;
  backgroundColor?: string;
  opacity?: number;
  flex?: number;
  flexShrink?: number;
  marginTop?: number;
  marginBottom?: number;
  marginLeft?: number;
  marginRight?: number;
  width?: number;
  height?: number;
  minWidth?: number;
  maxWidth?: number;
  position?: 'relative' | 'absolute';
  left?: number;
  top?: number;
  right?: number;
  bottom?: number;
  zIndex?: number;
}

export interface NitroImageStyle {
  width?: number;
  height?: number;
  minWidth?: number;
  maxWidth?: number;
  minHeight?: number;
  maxHeight?: number;
  aspectRatio?: number;
  borderRadius?: number;
  borderTopLeftRadius?: number;
  borderTopRightRadius?: number;
  borderBottomRightRadius?: number;
  borderBottomLeftRadius?: number;
  borderCurve?: 'circular' | 'continuous';
  borderWidth?: number;
  borderColor?: string;
  backgroundColor?: string;
  tintColor?: string;
  opacity?: number;
  flex?: number;
  flexShrink?: number;
  marginTop?: number;
  marginBottom?: number;
  marginLeft?: number;
  marginRight?: number;
  resizeMode?: NativeTemplateResizeMode;
  position?: 'relative' | 'absolute';
  left?: number;
  top?: number;
  right?: number;
  bottom?: number;
  zIndex?: number;
}

export interface NitroViewProps {
  style?: StyleProp<NitroBoxStyle>;
  nativeID?: string;
  testID?: string;
  collapsable?: boolean;
  children?: React.ReactNode;
}

export interface NitroPressableProps extends NitroViewProps {
  onPress?: () => void;
  onLongPress?: () => void;
  onPressIn?: () => void;
  onPressOut?: () => void;
  pressOpacity?: number;
  pressScale?: number;
  androidRippleColor?: string;
}

export interface NitroTextProps {
  style?: StyleProp<NitroTextStyle>;
  numberOfLines?: number;
  numericRoll?: boolean;
  nativeID?: string;
  testID?: string;
  children?: React.ReactNode;
}

export interface NitroImageProps {
  source: ImageSourcePropType | {uri: string};
  style?: StyleProp<NitroImageStyle>;
  resizeMode?: NativeTemplateResizeMode;
  androidHardwareBitmap?: boolean;
  fadeDuration?: number;
  nativeID?: string;
  testID?: string;
}

export interface NitroGradientProps {
  colors: ReadonlyArray<string>;
  locations?: ReadonlyArray<number>;
  start?: {x: number; y: number};
  end?: {x: number; y: number};
  style?: StyleProp<NitroBoxStyle>;
  children?: React.ReactNode;
}

export interface NitroPathProps {
  d: string;
  viewBoxWidth?: number;
  viewBoxHeight?: number;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  fillRule?: 'nonzero' | 'evenodd';
  style?: StyleProp<NitroBoxStyle>;
}

export interface NitroDrawProps {
  /** Compact base64 `'NLD1'` op stream produced by `NitroDrawWriter` / `buildNitroDrawOps`. */
  ops: string;
  cullOffscreen?: boolean;
  style?: StyleProp<NitroBoxStyle>;
}

export interface NitroIslandProps {
  /** Unique identifier of this island within the row template. */
  id: string;
  hydrate?: NativeTemplateIslandHydrate;
  dragAxes?: NativeTemplateDragAxes;
  /** Native-compilable fallback subtree painted at 60fps during fling / before hydration. */
  fallback?: React.ReactElement;
  style?: StyleProp<NitroBoxStyle>;
  children?: React.ReactNode;
}

export function NitroView({style, children, ...rest}: NitroViewProps): React.ReactElement {
  return (
    <View style={style as StyleProp<ViewStyle>} {...rest}>
      {children}
    </View>
  );
}

export function NitroPressable({
  style,
  children,
  onPress,
  onLongPress,
  onPressIn,
  onPressOut,
  pressOpacity = 1,
  pressScale = 1,
  androidRippleColor,
  ...rest
}: NitroPressableProps): React.ReactElement {
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      onPressIn={onPressIn}
      onPressOut={onPressOut}
      android_ripple={androidRippleColor ? {color: androidRippleColor} : undefined}
      style={({pressed}) => [
        style as StyleProp<ViewStyle>,
        pressed && (pressOpacity < 1 || pressScale !== 1)
          ? {opacity: pressOpacity, transform: [{scale: pressScale}]}
          : undefined,
      ]}
      {...rest}>
      {children}
    </Pressable>
  );
}

export function NitroText({
  style,
  numberOfLines,
  children,
  nativeID,
  testID,
}: NitroTextProps): React.ReactElement {
  return (
    <Text
      style={style as StyleProp<TextStyle>}
      numberOfLines={numberOfLines}
      nativeID={nativeID}
      testID={testID}>
      {children}
    </Text>
  );
}

export function NitroImage({
  source,
  style,
  resizeMode,
  nativeID,
  testID,
}: NitroImageProps): React.ReactElement {
  return (
    <Image
      source={source as ImageSourcePropType}
      style={style as StyleProp<ImageStyle>}
      resizeMode={resizeMode}
      nativeID={nativeID}
      testID={testID}
    />
  );
}

export function NitroGradient({colors, style, children}: NitroGradientProps): React.ReactElement {
  return (
    <View style={[{backgroundColor: colors[0] ?? 'transparent'}, style as StyleProp<ViewStyle>]}>
      {children}
    </View>
  );
}

export function NitroPath({style}: NitroPathProps): React.ReactElement {
  return <View style={style as StyleProp<ViewStyle>} />;
}

export function NitroDraw({style}: NitroDrawProps): React.ReactElement {
  return <View style={style as StyleProp<ViewStyle>} />;
}

export function NitroIsland({style, children, fallback}: NitroIslandProps): React.ReactElement {
  return <View style={style as StyleProp<ViewStyle>}>{children ?? fallback ?? null}</View>;
}

export const Nitro = {
  View: NitroView,
  Text: NitroText,
  Image: NitroImage,
  Pressable: NitroPressable,
  Gradient: NitroGradient,
  Path: NitroPath,
  Draw: NitroDraw,
  Island: NitroIsland,
} as const;
