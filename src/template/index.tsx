/**
 * `@nhcorrea/react-native-nitro-list/template`
 *
 * Strictly typed, native-compilable React Native primitives (`NitroList.View`, `NitroList.Text`,
 * `NitroList.Image`, `NitroList.Pressable`, `NitroList.Gradient`, `NitroList.Path`,
 * `NitroList.Draw`, `NitroList.Island` — also available as named exports `NitroListView`,
 * `NitroListText`, etc.) plus the zero-allocation `NitroListDrawWriter` binary DisplayList encoder.
 *
 * - With `@nhcorrea/react-native-nitro-list/babel`: compiles directly into zero-JS native HWUI
 *   `RenderNode` / iOS `NLTemplateCanvasCell` templates at build time.
 * - Without Babel (Jest, Web, Expo Go, fallback): renders standard React Native primitives with
 *   identical layout & props so your code works everywhere out of the box.
 */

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
  NITRO_LIST_DRAW_MAGIC,
  NitroListDrawWriter,
  buildNitroListDrawOps,
  parseDrawColor,
  type NitroListDrawGradientStop,
} from './drawWriter';

export {
  NitroListDraw,
  NitroListGradient,
  NitroListImage,
  NitroListIsland,
  NitroListPath,
  NitroListPressable,
  NitroListTemplatePrimitives as NitroListTemplate,
  NitroListText,
  NitroListView,
  type NitroListBoxStyle,
  type NitroListDrawProps,
  type NitroListGradientProps,
  type NitroListImageProps,
  type NitroListImageStyle,
  type NitroListIslandProps,
  type NitroListPathProps,
  type NitroListPressableProps,
  type NitroListTextProps,
  type NitroListTextStyle,
  type NitroListViewProps,
} from './primitives';
