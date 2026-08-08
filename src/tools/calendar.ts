import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import {
  getCalendarEvents,
  getSourceCalendars,
  createCalendarEvent,
  updateCalendarEvent,
  deleteCalendarEvent,
} from "../api/endpoints/calendar.js";
import { findCategoryByName, getCategories } from "../api/endpoints/categories.js";
import { getTodayDate, parseDate, formatDateForDisplay, withTimezoneOffset } from "../utils/dates.js";
import { formatErrorForMcp } from "../utils/errors.js";
import { getConfig } from "../config.js";

/**
 * Resolve family member names to Skylight category IDs (live lookup, same
 * mechanism chores/rewards tools already use) - callers should never need
 * to know or pass raw numeric category IDs.
 */
async function resolveCategoryIds(names: string[]): Promise<{ ids: string[] } | { error: string }> {
  const ids: string[] = [];
  const notFound: string[] = [];

  for (const name of names) {
    const category = await findCategoryByName(name);
    if (category) {
      ids.push(category.id);
    } else {
      notFound.push(name);
    }
  }

  if (notFound.length > 0) {
    const categories = await getCategories();
    const available = categories.map((c) => c.attributes.label ?? c.id).join(", ");
    return {
      error: `Could not find family member(s): ${notFound.join(", ")}. Available: ${available || "none found"}`,
    };
  }

  return { ids };
}

export function registerCalendarTools(server: McpServer): void {
  // get_calendar_events tool
  server.tool(
    "get_calendar_events",
    `Get calendar events from Skylight.

Use this to answer questions like:
- "What's on my calendar today?"
- "What do we have scheduled this weekend?"
- "Are there any events on Friday?"

Returns a list of events with their titles, times, and details.`,
    {
      date: z
        .string()
        .optional()
        .describe("Start date (YYYY-MM-DD or 'today', 'tomorrow', day name). Defaults to today."),
      dateEnd: z
        .string()
        .optional()
        .describe("End date (YYYY-MM-DD). Defaults to same as start date."),
    },
    async ({ date, dateEnd }) => {
      try {
        const config = getConfig();
        const startDate = date ? parseDate(date, config.timezone) : getTodayDate(config.timezone);
        const endDate = dateEnd ? parseDate(dateEnd, config.timezone) : startDate;

        const events = await getCalendarEvents({
          dateMin: startDate,
          dateMax: endDate,
          timezone: config.timezone,
        });

        if (events.length === 0) {
          const dateRange =
            startDate === endDate
              ? formatDateForDisplay(startDate)
              : `${formatDateForDisplay(startDate)} to ${formatDateForDisplay(endDate)}`;
          return {
            content: [
              {
                type: "text" as const,
                text: `No calendar events found for ${dateRange}.`,
              },
            ],
          };
        }

        // Format events for display
        const eventList = events
          .map((event) => {
            const attrs = event.attributes;
            const parts: string[] = [];

            // Add all available attributes
            for (const [key, value] of Object.entries(attrs)) {
              if (value !== null && value !== undefined) {
                parts.push(`  ${key}: ${value}`);
              }
            }

            return `- Event (ID: ${event.id})\n${parts.join("\n")}`;
          })
          .join("\n\n");

        const dateRange =
          startDate === endDate
            ? formatDateForDisplay(startDate)
            : `${formatDateForDisplay(startDate)} to ${formatDateForDisplay(endDate)}`;

        return {
          content: [
            {
              type: "text" as const,
              text: `Calendar events for ${dateRange}:\n\n${eventList}`,
            },
          ],
        };
      } catch (error) {
        return {
          content: [
            {
              type: "text" as const,
              text: formatErrorForMcp(error),
            },
          ],
          isError: true,
        };
      }
    }
  );

  // get_source_calendars tool
  server.tool(
    "get_source_calendars",
    `Get connected calendar sources synced to Skylight.

Use this to answer:
- "Which calendars are synced to Skylight?"
- "What calendar accounts are connected?"

Returns a list of connected calendar sources (Google, iCloud, etc.).`,
    {},
    async () => {
      try {
        const calendars = await getSourceCalendars();

        if (calendars.length === 0) {
          return {
            content: [
              {
                type: "text" as const,
                text: "No calendar sources are connected to Skylight.",
              },
            ],
          };
        }

        const calendarList = calendars
          .map((cal) => {
            const attrs = cal.attributes;
            const parts: string[] = [`- Calendar (ID: ${cal.id})`];

            for (const [key, value] of Object.entries(attrs)) {
              if (value !== null && value !== undefined) {
                parts.push(`  ${key}: ${value}`);
              }
            }

            return parts.join("\n");
          })
          .join("\n\n");

        return {
          content: [
            {
              type: "text" as const,
              text: `Connected calendar sources:\n\n${calendarList}`,
            },
          ],
        };
      } catch (error) {
        return {
          content: [
            {
              type: "text" as const,
              text: formatErrorForMcp(error),
            },
          ],
          isError: true,
        };
      }
    }
  );

  // create_calendar_event tool
  server.tool(
    "create_calendar_event",
    `Create a new calendar event in Skylight.

Use this when:
- Scheduling a new event: "Add a dentist appointment on Friday at 2pm"
- Creating family activities: "Schedule soccer practice every Saturday at 10am"
- Adding reminders: "Put Mom's birthday on the calendar"

Parameters:
- summary (required): Event title (e.g., "Dentist Appointment")
- startsAt (required): Start time in ISO format or natural language
- endsAt (required): End time in ISO format or natural language
- allDay: Set to true for all-day events
- description: Additional notes for the event
- location: Where the event takes place
- categoryNames: Family member names to associate with the event (e.g., ["Dad", "Claire"])

Returns: The created event details.`,
    {
      summary: z.string().describe("Event title (e.g., 'Dentist Appointment')"),
      startsAt: z
        .string()
        .describe(
          "Start time, e.g. '2025-01-15T14:00:00'. If given without a UTC offset, it's treated as local wall-clock time in the configured SKYLIGHT_TIMEZONE (not UTC) - include an explicit offset (e.g. '...-05:00') only if you mean a specific instant regardless of household timezone."
        ),
      endsAt: z
        .string()
        .describe(
          "End time, e.g. '2025-01-15T15:00:00'. Same offset-less-means-local-timezone rule as startsAt."
        ),
      allDay: z.boolean().optional().default(false).describe("True for all-day events"),
      description: z.string().optional().describe("Additional notes for the event"),
      location: z.string().optional().describe("Event location"),
      categoryNames: z
        .array(z.string())
        .optional()
        .describe("Family member names to assign (e.g., ['Dad', 'Claire']) - resolved to category IDs automatically"),
    },
    async ({ summary, startsAt, endsAt, allDay, description, location, categoryNames }) => {
      try {
        const config = getConfig();

        let categoryIds: string[] | undefined;
        if (categoryNames && categoryNames.length > 0) {
          const resolved = await resolveCategoryIds(categoryNames);
          if ("error" in resolved) {
            return { content: [{ type: "text" as const, text: resolved.error }], isError: true };
          }
          categoryIds = resolved.ids;
        }

        const event = await createCalendarEvent({
          summary,
          starts_at: withTimezoneOffset(startsAt, config.timezone),
          ends_at: withTimezoneOffset(endsAt, config.timezone),
          all_day: allDay,
          description,
          location,
          category_ids: categoryIds,
          timezone: config.timezone,
          kind: "standard",
        });

        return {
          content: [
            {
              type: "text" as const,
              text: `Created calendar event "${summary}" (ID: ${event.id})`,
            },
          ],
        };
      } catch (error) {
        return {
          content: [{ type: "text" as const, text: formatErrorForMcp(error) }],
          isError: true,
        };
      }
    }
  );

  // update_calendar_event tool
  server.tool(
    "update_calendar_event",
    `Update an existing calendar event.

Use this when:
- Changing event time: "Move the dentist appointment to 3pm"
- Updating event details: "Add location to the meeting"
- Renaming an event: "Change 'Doctor' to 'Dr. Smith checkup'"

Parameters:
- eventId (required): ID of the event to update (from get_calendar_events)
- summary: New title for the event
- startsAt: New start time (ISO format)
- endsAt: New end time (ISO format)
- description: Updated notes
- location: Updated location
- categoryNames: Updated family member assignments (e.g., ["Dad", "Claire"], or [] to clear)

Returns: The updated event details.`,
    {
      eventId: z.string().describe("ID of the event to update"),
      summary: z.string().optional().describe("New event title"),
      startsAt: z
        .string()
        .optional()
        .describe(
          "New start time, e.g. '2025-01-15T14:00:00'. If given without a UTC offset, it's treated as local wall-clock time in the configured SKYLIGHT_TIMEZONE (not UTC)."
        ),
      endsAt: z
        .string()
        .optional()
        .describe("New end time, e.g. '2025-01-15T15:00:00'. Same offset-less-means-local-timezone rule as startsAt."),
      allDay: z.boolean().optional().describe("Change to all-day event"),
      description: z.string().optional().describe("Updated notes"),
      location: z.string().optional().describe("Updated location"),
      categoryNames: z
        .array(z.string())
        .optional()
        .describe("Updated family member names (e.g., ['Dad', 'Claire']), or [] to clear assignments - resolved to category IDs automatically"),
    },
    async ({ eventId, summary, startsAt, endsAt, allDay, description, location, categoryNames }) => {
      try {
        const config = getConfig();
        const updates: Record<string, unknown> = {};
        if (summary !== undefined) updates.summary = summary;
        if (startsAt !== undefined) updates.starts_at = withTimezoneOffset(startsAt, config.timezone);
        if (endsAt !== undefined) updates.ends_at = withTimezoneOffset(endsAt, config.timezone);
        if (allDay !== undefined) updates.all_day = allDay;
        if (description !== undefined) updates.description = description;
        if (location !== undefined) updates.location = location;

        if (categoryNames !== undefined) {
          if (categoryNames.length === 0) {
            updates.category_ids = [];
          } else {
            const resolved = await resolveCategoryIds(categoryNames);
            if ("error" in resolved) {
              return { content: [{ type: "text" as const, text: resolved.error }], isError: true };
            }
            updates.category_ids = resolved.ids;
          }
        }

        const event = await updateCalendarEvent(eventId, updates);

        return {
          content: [
            {
              type: "text" as const,
              text: `Updated calendar event (ID: ${event.id})`,
            },
          ],
        };
      } catch (error) {
        return {
          content: [{ type: "text" as const, text: formatErrorForMcp(error) }],
          isError: true,
        };
      }
    }
  );

  // delete_calendar_event tool
  server.tool(
    "delete_calendar_event",
    `Delete a calendar event from Skylight.

Use this when:
- Canceling an event: "Remove the dentist appointment"
- Deleting old events: "Delete the meeting from yesterday"

Parameters:
- eventId (required): ID of the event to delete (from get_calendar_events)

Note: This permanently removes the event. For recurring events, this may only delete one instance.`,
    {
      eventId: z.string().describe("ID of the event to delete"),
    },
    async ({ eventId }) => {
      try {
        await deleteCalendarEvent(eventId);
        return {
          content: [
            {
              type: "text" as const,
              text: `Deleted calendar event (ID: ${eventId})`,
            },
          ],
        };
      } catch (error) {
        return {
          content: [{ type: "text" as const, text: formatErrorForMcp(error) }],
          isError: true,
        };
      }
    }
  );
}
