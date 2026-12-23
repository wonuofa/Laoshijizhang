package com.example.laoshijizhang;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.provider.Telephony;
import android.telephony.SmsMessage;

/**
 * 收到短信时把原文塞进队列。解析全部交给 Web 层做 —— 银行改一次格式，
 * 只要改 JS 就行，不用重新发版原生。
 */
public class SmsReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context ctx, Intent intent) {
        try {
            if (!Telephony.Sms.Intents.SMS_RECEIVED_ACTION.equals(intent.getAction())) return;
            SmsMessage[] parts = Telephony.Sms.Intents.getMessagesFromIntent(intent);
            if (parts == null || parts.length == 0) return;

            StringBuilder body = new StringBuilder();
            String from = "";
            long t = System.currentTimeMillis();
            for (SmsMessage m : parts) {
                if (m == null) continue;
                body.append(m.getMessageBody() == null ? "" : m.getMessageBody());
                if (from.isEmpty() && m.getOriginatingAddress() != null) from = m.getOriginatingAddress();
                if (m.getTimestampMillis() > 0) t = m.getTimestampMillis();
            }
            SmsQueue.push(ctx, from, body.toString(), t);
        } catch (Exception ignored) { }
    }
}
