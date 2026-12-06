import { useMutation, useQuery } from "@tanstack/react-query";
import type { ContractOutput, contracts } from "@veltic/shared";
import { queryClient, trpc } from "../../lib/api.ts";

export { idempotencyKey } from "../../lib/api.ts";
export type DeskNotificationChannel = ContractOutput<typeof contracts.deskDeliveryChannels>[number];
export type DeskDeliveryPreferences = ContractOutput<typeof contracts.deskDeliveryPreferences>;
export type DeskNotification = ContractOutput<typeof contracts.deskDeliveryInbox>[number];
export type DeskDelivery = ContractOutput<typeof contracts.deskDeliveryDeliveries>[number];

export const useDeskNotificationChannels = () =>
  useQuery({ ...trpc.deskDelivery.channels.queryOptions({}), refetchInterval: false });
export const useDeskDeliveryPreferences = () =>
  useQuery({ ...trpc.deskDelivery.preferences.queryOptions({}), refetchInterval: false });
export const useDeskNotificationInbox = (unreadOnly = false, limit = 50) =>
  useQuery({ ...trpc.deskDelivery.inbox.queryOptions({ unreadOnly, limit }), refetchInterval: false });
export const useDeskDeliveryHistory = (channelId: string, limit = 50) =>
  useQuery({ ...trpc.deskDelivery.deliveries.queryOptions({ channelId, limit }), refetchInterval: false });
export const useDeskWebhookKey = (channelId: string, enabled = false) =>
  useQuery({ ...trpc.deskDelivery.webhookKey.queryOptions({ channelId }), enabled, gcTime: 0, refetchInterval: false });

const refreshDeskDelivery = () => queryClient.invalidateQueries({ queryKey: trpc.deskDelivery.pathKey() });
export const useCreateDeskNotificationChannel = () =>
  useMutation(trpc.deskDelivery.createChannel.mutationOptions({ onSuccess: refreshDeskDelivery }));
export const useUpdateDeskNotificationChannel = () =>
  useMutation(trpc.deskDelivery.updateChannel.mutationOptions({ onSuccess: refreshDeskDelivery }));
export const useDeleteDeskNotificationChannel = () =>
  useMutation(trpc.deskDelivery.deleteChannel.mutationOptions({ onSuccess: refreshDeskDelivery }));
export const useUpdateDeskDeliveryPreferences = () =>
  useMutation(trpc.deskDelivery.updatePreferences.mutationOptions({ onSuccess: refreshDeskDelivery }));
export const useReadDeskNotification = () =>
  useMutation(trpc.deskDelivery.readInbox.mutationOptions({ onSuccess: refreshDeskDelivery }));
// Morning brief and Notifications.
export const useTestDeskNotificationChannel = () => useMutation(trpc.deskDelivery.testChannel.mutationOptions());
export const useReplaceDeskWebhookKey = () =>
  useMutation(trpc.deskDelivery.replaceKey.mutationOptions({ onSuccess: refreshDeskDelivery }));

// Push and chat channels.
export const useSaveChatChannel = () =>
  useMutation(trpc.deskDelivery.saveChat.mutationOptions({ onSuccess: refreshDeskDelivery }));
export const useSubscribePush = () =>
  useMutation(trpc.deskDelivery.subscribePush.mutationOptions({ onSuccess: refreshDeskDelivery }));
export const useLinkTelegram = () =>
  useMutation(trpc.deskDelivery.linkTelegram.mutationOptions({ onSuccess: refreshDeskDelivery }));
export const useRetryNotificationChannel = () =>
  useMutation(trpc.deskDelivery.retryChannel.mutationOptions({ onSuccess: refreshDeskDelivery }));
