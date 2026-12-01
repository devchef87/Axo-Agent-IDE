// Chat composer: text, attachments (camera, photos, files), send and Stop for the selected agent.
import { useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, View } from 'react-native';
import { Text, TextInput } from './text.tsx';
import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { Feather, MaterialIcons } from '@expo/vector-icons';
import type { Agent } from '@axo/protocol';
import { formatBytes, nameFor, sentPreviews, withAttachments, type Attachment } from '../lib/attachments.ts';
import { C } from '../theme.ts';
import { showSheet } from './dialog.tsx';

/**
 * Floating pill composer: + (attach) on the left, a borderless 1–6 line field, and one round button on the right:
 * send (arrow, disabled until there's something to send), or stop while the agent works and the field is empty.
 * Messages sent mid-turn are queued by the node and go in at the next turn boundary.
 * Attachments upload first, then their paths are appended to the message (like the desktop).
 */
export function Composer({ agent, disabled, onSend, onStop, onUpload }: {
  agent: Agent;
  disabled: boolean;                // node offline
  onSend: (text: string) => Promise<void>;
  onStop: () => Promise<void>;
  onUpload: (files: Attachment[]) => Promise<string[]>;
}) {
  const [text, setText] = useState('');
  const [files, setFiles] = useState<Attachment[]>([]);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const working = agent.status === 'working' || agent.status === 'starting';
  const canSend = (!!text.trim() || files.length > 0) && !sending && !disabled;

  const add = (picked: Attachment[]) => {
    if (!picked.length) return;
    setError(null);
    setFiles((cur) => [...cur, ...picked].slice(0, 10)); // at most 10 attachments per message
  };

  const pickMedia = async (camera: boolean) => {
    try {
      if (camera) {
        const p = await ImagePicker.requestCameraPermissionsAsync();
        if (!p.granted) { setError('Camera access is off for Axo. Turn it on in Settings.'); return; }
      }
      const opts: ImagePicker.ImagePickerOptions = { mediaTypes: ['images', 'videos'], quality: 0.85, allowsMultipleSelection: !camera, selectionLimit: 10 };
      const r = camera ? await ImagePicker.launchCameraAsync(opts) : await ImagePicker.launchImageLibraryAsync(opts);
      if (r.canceled) return;
      add(r.assets.map((a, i) => ({
        id: `${Date.now()}-${i}`,
        uri: a.uri,
        name: a.fileName || nameFor(a.uri, a.mimeType, a.type === 'video' ? 'video' : 'photo'),
        mimeType: a.mimeType ?? null,
        size: a.fileSize ?? null,
        image: a.type !== 'video',
      })));
    } catch (e: any) { setError(e?.message ?? 'Could not open the picker.'); }
  };

  const pickFile = async () => {
    try {
      const r = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
      if (r.canceled) return;
      add(r.assets.map((a, i) => ({
        id: `${Date.now()}-${i}`,
        uri: a.uri,
        name: a.name || nameFor(a.uri, a.mimeType),
        mimeType: a.mimeType ?? null,
        size: a.size ?? null,
        image: !!a.mimeType?.startsWith('image/'),
      })));
    } catch (e: any) { setError(e?.message ?? 'Could not open files.'); }
  };

  const send = async () => {
    if (!canSend) return;
    setSending(true);
    setError(null);
    try {
      const paths = files.length ? await onUpload(files) : [];
      // Remember each photo's local uri by its server path, so the sent bubble can show it without downloading.
      paths.forEach((p, i) => { if (files[i]?.image) sentPreviews.set(p, files[i].uri); });
      await onSend(withAttachments(text.trim(), paths));
      setText('');
      setFiles([]);
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    } catch (e: any) {
      setError(e?.message ?? 'Could not send.');
    } finally {
      setSending(false);
    }
  };

  const stop = async () => {
    setStopping(true);
    setError(null);
    try { await onStop(); void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning); }
    catch (e: any) { setError(e?.message ?? 'Could not stop.'); }
    finally { setStopping(false); }
  };

  const attach = () => showSheet([
    { label: 'Camera', icon: 'camera', onPress: () => void pickMedia(true) },
    { label: 'Photos', icon: 'image', onPress: () => void pickMedia(false) },
    { label: 'Files', icon: 'file', onPress: () => void pickFile() },
  ]);
  const showStop = working && !canSend && !sending; // typing while the agent works turns Stop back into Send (queue)

  return (
    <View pointerEvents="box-none" style={{ paddingHorizontal: 12 }}>
      {(error || agent.queued > 0) && (
        <View style={{ alignSelf: 'center', marginBottom: 8, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 16, backgroundColor: C.inset }}>
          <Text style={{ color: error ? C.danger : C.muted, fontSize: 13 }} numberOfLines={2}>
            {error ?? `${agent.queued} queued`}
          </Text>
        </View>
      )}
      <View style={{ backgroundColor: C.inset, borderRadius: 26, padding: 6 }}>
        {files.length > 0 && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ gap: 8, paddingHorizontal: 6, paddingTop: 6, paddingBottom: 4 }}>
            {files.map((f) => <Chip key={f.id} file={f} uploading={sending} onRemove={() => setFiles((cur) => cur.filter((x) => x.id !== f.id))} />)}
          </ScrollView>
        )}
        <View style={{ flexDirection: 'row', alignItems: 'flex-end' }}>
          <Pressable onPress={attach} disabled={disabled || sending} accessibilityLabel="Attach photos or files"
            style={({ pressed }) => ({ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? C.hover : 'transparent', opacity: disabled ? 0.5 : 1 })}>
            <MaterialIcons name="add" size={24} color={C.muted} />
          </Pressable>
          <TextInput
            value={text}
            onChangeText={setText}
            placeholder={disabled ? 'Server offline' : `Message ${agent.name}`}
            placeholderTextColor={C.dim}
            selectionColor="rgba(229,225,227,0.35)"
            cursorColor={C.primary}
            multiline
            autoCapitalize="sentences"
            editable={!disabled}
            style={{ flex: 1, color: C.primary, fontSize: 16, lineHeight: 22, minHeight: 40, maxHeight: 6 * 22 + 18, paddingHorizontal: 8, paddingTop: 9, paddingBottom: 9 }}
            textAlignVertical="center"
          />
          {showStop ? (
            <Pressable onPress={stop} disabled={stopping || disabled} accessibilityLabel="Stop"
              style={({ pressed }) => ({ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? C.accentHover : C.accent })}>
              {stopping ? <ActivityIndicator size="small" color={C.accentFg} /> : <MaterialIcons name="stop" size={22} color={C.accentFg} />}
            </Pressable>
          ) : (
            <Pressable onPress={send} disabled={!canSend} accessibilityLabel={working ? 'Queue' : 'Send'}
              style={({ pressed }) => ({ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: canSend ? (pressed ? C.accentHover : C.accent) : C.sendOff })}>
              {sending ? <ActivityIndicator size="small" color={C.accentFg} /> : <MaterialIcons name="arrow-upward" size={22} color={canSend ? C.accentFg : C.sendOffFg} />}
            </Pressable>
          )}
        </View>
      </View>
    </View>
  );
}

/** A pending attachment: thumbnail or name card, a spinner while uploading, otherwise a remove button. */
function Chip({ file, uploading, onRemove }: { file: Attachment; uploading: boolean; onRemove: () => void }) {
  return (
    <View>
      {file.image ? (
        <Image source={{ uri: file.uri }} style={{ width: 60, height: 60, borderRadius: 14, backgroundColor: C.control }} />
      ) : (
        <View style={{ width: 140, height: 60, borderRadius: 14, backgroundColor: C.control, paddingHorizontal: 10, justifyContent: 'center' }}>
          <Text style={{ color: C.primary, fontSize: 13 }} numberOfLines={2}>{file.name}</Text>
          {file.size != null && <Text style={{ color: C.dim, fontSize: 11.5, marginTop: 2 }}>{formatBytes(file.size)}</Text>}
        </View>
      )}
      {uploading && (
        <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, borderRadius: 14, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center' }}>
          <ActivityIndicator size="small" color={C.primary} />
        </View>
      )}
      {!uploading && (
        <Pressable onPress={onRemove} hitSlop={8} accessibilityLabel={`Remove ${file.name}`}
          style={{ position: 'absolute', top: 4, right: 4, width: 20, height: 20, borderRadius: 10, backgroundColor: 'rgba(0,0,0,0.7)', alignItems: 'center', justifyContent: 'center' }}>
          <Feather name="x" size={12} color="#fff" />
        </Pressable>
      )}
    </View>
  );
}

