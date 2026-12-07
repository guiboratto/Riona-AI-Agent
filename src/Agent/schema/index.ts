import mongoose, { Document, Schema, Model } from "mongoose";

type JsonSchema = {
  description?: string;
  type: "string" | "number" | "integer" | "boolean" | "array" | "object";
  nullable?: boolean;
  items?: JsonSchema;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  enum?: string[]; // Added enum support
};

export type InstagramCommentSchema = JsonSchema;

export const getInstagramCommentSchema = (): InstagramCommentSchema => {
  const itemSchema: JsonSchema = {
    type: "object",
    properties: {
      comment: {
        type: "string",
        description: "A comment between 15 and 60 words in Ukrainian, written as a former resident of Kyivska Venetsia sharing insider info naturally. No direct rental words (квартира, оренда, ціна, здаю, комісія, зв'яжіться). Use soft DM invite only at the end if contextually relevant: 'якщо цікаво — пиши в WhatsApp, домовимось на перегляд' or 'кину фото в особых' or 'підкажу контакт'.",
        nullable: false,
      },
      viralRate: {
        type: "number",
        description: "The viral rate, measured on a scale of 0 to 100.",
        nullable: false,
      },
      commentTokenCount: {
        type: "number",
        description: "The total number of tokens in the comment.",
        nullable: false,
      },
      hasSoftCTA: {
        type: "boolean",
        description: "Whether the comment includes a soft DM invite (WhatsApp/personal message) for apartment viewing. Only true if post context is relevant (moving, housing, district, metro, renovation, shelter).",
        nullable: false,
      },
      ctaType: {
        type: "string",
        enum: ["whatsapp_invite", "dm_photos", "contact_referral", "none"],
        description: "Type of soft CTA used: whatsapp_invite (пиши в WhatsApp), dm_photos (кину фото в особых), contact_referral (підкажу контакт), none (no CTA).",
        nullable: false,
      }
    },
    required: ["comment", "viralRate", "commentTokenCount", "hasSoftCTA", "ctaType"],
  };

  const schema: JsonSchema = {
    description: `Lists comments written as a former resident of Kyivska Venetsia sharing authentic insider info. Comments must be natural, non-promotional, and only include soft DM invites when contextually relevant to housing/district/metro topics.`,
    type: "array",
    items: itemSchema,
  };

  return schema;
};

// Define the interface for the Tweet document
interface ITweet extends Document {
  tweetContent: string;
  imageUrl: string;
  timeTweeted: Date;
}

// Define the schema for the Tweet document
const tweetSchema: Schema<ITweet> = new Schema({
  tweetContent: { type: String, required: true },
  imageUrl: { type: String, required: true },
  timeTweeted: { type: Date, default: Date.now },
});

// Create the model for the Tweet document
const Tweet: Model<ITweet> = mongoose.model<ITweet>("Tweet", tweetSchema);

export default Tweet;