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

export interface NitroListBoxStyle {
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

export interface NitroListTextStyle {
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

export interface NitroListImageStyle {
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

export interface NitroListViewProps {
  style?: StyleProp<NitroListBoxStyle>;
  nativeID?: string;
  testID?: string;
  collapsable?: boolean;
  children?: React.ReactNode;
}

export interface NitroListPressableProps extends NitroListViewProps {
  onPress?: () => void;
  onLongPress?: () => void;
  onPressIn?: () => void;
  onPressOut?: () => void;
  pressOpacity?: number;
  pressScale?: number;
  androidRippleColor?: string;
}

export interface NitroListTextProps {
  style?: StyleProp<NitroListTextStyle>;
  numberOfLines?: number;
  numericRoll?: boolean;
  nativeID?: string;
  testID?: string;
  children?: React.ReactNode;
}

export interface NitroListImageProps {
  source: ImageSourcePropType | {uri: string};
  style?: StyleProp<NitroListImageStyle>;
  resizeMode?: NativeTemplateResizeMode;
  androidHardwareBitmap?: boolean;
  fadeDuration?: number;
  nativeID?: string;
  testID?: string;
}

export interface NitroListGradientProps {
  colors: ReadonlyArray<string>;
  locations?: ReadonlyArray<number>;
  start?: {x: number; y: number};
  end?: {x: number; y: number};
  style?: StyleProp<NitroListBoxStyle>;
  children?: React.ReactNode;
}

export interface NitroListPathProps {
  d: string;
  viewBoxWidth?: number;
  viewBoxHeight?: number;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  fillRule?: 'nonzero' | 'evenodd';
  style?: StyleProp<NitroListBoxStyle>;
}

export interface NitroListDrawProps {
  /** Compact base64 `'NLD1'` op stream produced by `NitroListDrawWriter` / `buildNitroListDrawOps`. */
  ops: string;
  cullOffscreen?: boolean;
  style?: StyleProp<NitroListBoxStyle>;
}

export interface NitroListIslandProps {
  /** Unique identifier of this island within the row template. */
  id: string;
  hydrate?: NativeTemplateIslandHydrate;
  dragAxes?: NativeTemplateDragAxes;
  /** Native-compilable fallback subtree painted at 60fps during fling / before hydration. */
  fallback?: React.ReactElement;
  style?: StyleProp<NitroListBoxStyle>;
  children?: React.ReactNode;
}

export function NitroListView({style, children, ...rest}: NitroListViewProps): React.ReactElement {
  return (
    <View style={style as StyleProp<ViewStyle>} {...rest}>
      {children}
    </View>
  );
}

export function NitroListPressable({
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
}: NitroListPressableProps): React.ReactElement {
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

export function NitroListText({
  style,
  numberOfLines,
  children,
  nativeID,
  testID,
}: NitroListTextProps): React.ReactElement {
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

export function NitroListImage({
  source,
  style,
  resizeMode,
  nativeID,
  testID,
}: NitroListImageProps): React.ReactElement {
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

export function NitroListGradient({
  colors,
  style,
  children,
}: NitroListGradientProps): React.ReactElement {
  return (
    <View style={[{backgroundColor: colors[0] ?? 'transparent'}, style as StyleProp<ViewStyle>]}>
      {children}
    </View>
  );
}

export function NitroListPath({style}: NitroListPathProps): React.ReactElement {
  return <View style={style as StyleProp<ViewStyle>} />;
}

export function NitroListDraw({style}: NitroListDrawProps): React.ReactElement {
  return <View style={style as StyleProp<ViewStyle>} />;
}

export function NitroListIsland({
  style,
  children,
  fallback,
}: NitroListIslandProps): React.ReactElement {
  return <View style={style as StyleProp<ViewStyle>}>{children ?? fallback ?? null}</View>;
}

export const NitroListTemplatePrimitives = {
  View: NitroListView,
  Text: NitroListText,
  Image: NitroListImage,
  Pressable: NitroListPressable,
  Gradient: NitroListGradient,
  Path: NitroListPath,
  Draw: NitroListDraw,
  Island: NitroListIsland,
} as const;
