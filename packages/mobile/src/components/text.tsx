import { Text as RNText, TextInput as RNTextInput, type TextInputProps, type TextProps } from 'react-native';

/**
 * Text in the system font (Roboto on Android), which has real weights, so `fontWeight` is passed straight through.
 * Font scaling follows the phone's setting; nested text inherits it from its parent, so it's applied once.
 */
export function Text(props: TextProps) {
  return <RNText {...props} />;
}

export function TextInput(props: TextInputProps) {
  return <RNTextInput {...props} />;
}
