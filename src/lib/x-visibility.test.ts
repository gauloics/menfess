import assert from "node:assert/strict";
import test from "node:test";
import {
  buildVisibilityReport,
  classifyReply,
  classifyReplyFromHtml,
  isXLoginWall,
  parseSearchIds,
  parseSuggestion,
  parseTimelineTweets,
  parseUser,
  parseOfficialTimelineTweets,
  parseObserverSecrets,
  parseVisibleStatusIds,
  rememberVisibilityCheck,
  visibilityCooldownSec,
} from "./x-visibility.js";

const publicUser = {
  data: {
    user: {
      result: {
        __typename: "User",
        rest_id: "99",
        legacy: { screen_name: "ada", protected: false },
      },
    },
  },
};

test("parseObserverSecrets accepts raw token, cookie blob, or split ct0", () => {
  assert.equal(parseObserverSecrets({ authToken: "" }), null);
  assert.deepEqual(parseObserverSecrets({ authToken: "abc123token" }), {
    authToken: "abc123token",
    ct0: "",
  });
  assert.deepEqual(
    parseObserverSecrets({
      authToken: "auth_token=tokAAA; ct0=csrfBBB; other=1",
    }),
    { authToken: "tokAAA", ct0: "csrfBBB" },
  );
  assert.deepEqual(
    parseObserverSecrets({ authToken: "tokAAA", ct0: "csrfBBB" }),
    { authToken: "tokAAA", ct0: "csrfBBB" },
  );
});

test("parseUser reads the current user_result_by_screen_name payload", () => {
  const user = parseUser(
    {
      data: {
        user_result_by_screen_name: {
          result: {
            __typename: "User",
            rest_id: "99",
            legacy: { screen_name: "ada", protected: false },
          },
        },
      },
    },
    "ada",
  );
  assert.equal(user.state, "public");
  if (user.state === "public") assert.equal(user.id, "99");
});

test("parseSearchIds reads the nested search_by_raw_query.result payload", () => {
  const ids = parseSearchIds(
    {
      data: {
        search_by_raw_query: {
          result: {
            search_timeline: {
              timeline: { instructions: [{ entries: [tweetEntry("88", "99")] }] },
            },
          },
        },
      },
    },
    "99",
  );
  assert.deepEqual(ids, ["88"]);
});

test("classifyReplyFromHtml and login-wall detection", () => {
  assert.equal(isXLoginWall('<a href="/i/flow/login">Sign in to X</a>'), true);
  assert.equal(
    classifyReplyFromHtml('<a href="/ada/status/2123089023963169120">x</a><a href="/bob/status/2123089023963169121">y</a>', "2123089023963169120"),
    "visible",
  );
  assert.equal(
    classifyReplyFromHtml('<a href="/ada/status/2123089023963169120">x</a><a href="/bob/status/2123089023963169121">y</a>', "999999999999999999"),
    "missing",
  );
  assert.equal(classifyReplyFromHtml('<a href="/i/flow/login">Sign in to X</a>', "20"), "error");
});

test("parseVisibleStatusIds reads tweet ids from a logged-out profile page", () => {
  const html = '<a href="/jack/status/2123089023963169120">x</a><a href="/jack/status/2123089023963169120">dup</a>';
  assert.deepEqual(parseVisibleStatusIds(html), ["2123089023963169120"]);
});

test("parseUser reads a public profile", () => {
  const user = parseUser(publicUser, "ada");
  assert.equal(user.state, "public");
  if (user.state === "public") assert.equal(user.id, "99");
});

test("parseUser stops on a protected account", () => {
  const user = parseUser(
    {
      data: {
        user: {
          result: {
            __typename: "User",
            rest_id: "99",
            legacy: { screen_name: "ada", protected: true },
          },
        },
      },
    },
    "ada",
  );
  assert.equal(user.state, "protected");
  const report = buildVisibilityReport({ handle: "ada", user });
  assert.equal(report.checks[0]?.status, "ok");
  assert.equal(report.checks[1]?.status, "unknown");
  assert.match(report.checks[1]?.detail ?? "", /terkunci/);
});

test("parseUser reports suspended and missing accounts", () => {
  assert.equal(
    parseUser({ data: { user: { result: { __typename: "UserUnavailable", reason: "Suspended" } } } }, "ada").state,
    "suspended",
  );
  const missing = buildVisibilityReport({
    handle: "ada",
    user: { state: "missing", handle: "ada" },
  });
  assert.equal(missing.checks[0]?.status, "banned");
  assert.match(missing.checks[0]?.label ?? "", /tidak ditemukan/);
});

test("payload error stays unknown and is never a green check", () => {
  const report = buildVisibilityReport({
    handle: "ada",
    user: parseUser({ errors: [{ message: "Rate limit exceeded" }] }, "ada"),
  });
  assert.equal(report.checks[0]?.status, "unknown");
  assert.ok(report.checks.every((check) => check.status !== "ok"));
});

test("suggestion, search ban, ghost, and deboost decisions", () => {
  assert.equal(parseSuggestion({ num_results: 1, users: [{ id_str: "99", screen_name: "ada" }] }, "99", "ada"), "ok");
  assert.equal(parseSuggestion({ num_results: 0, users: [] }, "99", "ada"), "banned");

  const timeline = parseTimelineTweets(
    {
      data: {
        user: {
          result: {
            timeline: {
              timeline: {
                instructions: [
                  {
                    type: "TimelineAddEntries",
                    entries: [
                      tweetEntry("5", "99"),
                      tweetEntry("6", "99", "50"),
                      { content: { itemContent: { tweet_results: { result: { rest_id: "7", legacy: { id_str: "7", user_id_str: "99", retweeted_status_result: { result: { rest_id: "1" } } } } } } } },
                    ],
                  },
                ],
              },
            },
          },
        },
      },
    },
    "99",
  );
  assert.deepEqual(timeline?.originals, ["5"]);
  assert.deepEqual(timeline?.replies, [{ id: "6", parentId: "50" }]);

  const searchIds = parseSearchIds(
    {
      data: {
        search_by_raw_query: {
          search_timeline: { timeline: { instructions: [{ entries: [tweetEntry("5", "99")] }] } },
        },
      },
    },
    "99",
  );
  assert.deepEqual(searchIds, ["5"]);

  const clear = buildVisibilityReport({
    handle: "ada",
    user: { state: "public", id: "99", handle: "ada" },
    suggestion: "ok",
    originals: ["5"],
    searchIds: ["5"],
    replySamples: ["visible"],
  });
  assert.deepEqual(
    clear.checks.map((check) => check.status),
    ["ok", "ok", "ok", "ok", "ok"],
  );

  const searchBan = buildVisibilityReport({
    handle: "ada",
    user: { state: "public", id: "99", handle: "ada" },
    suggestion: "banned",
    originals: ["5"],
    searchIds: [],
    replySamples: ["visible"],
  });
  assert.equal(searchBan.checks.find((check) => check.key === "search")?.status, "banned");
  assert.equal(searchBan.checks.find((check) => check.key === "search_suggestion")?.status, "banned");

  const ghost = buildVisibilityReport({
    handle: "ada",
    user: { state: "public", id: "99", handle: "ada" },
    suggestion: "ok",
    originals: ["5"],
    searchIds: ["5"],
    replySamples: ["missing"],
  });
  assert.equal(ghost.checks.find((check) => check.key === "ghost")?.status, "banned");
  assert.equal(ghost.checks.find((check) => check.key === "reply_deboost")?.status, "unknown");

  const deboost = buildVisibilityReport({
    handle: "ada",
    user: { state: "public", id: "99", handle: "ada" },
    suggestion: "ok",
    originals: [],
    searchIds: [],
    replySamples: ["deboosted"],
  });
  assert.equal(deboost.checks.find((check) => check.key === "search")?.status, "unknown");
  assert.equal(deboost.checks.find((check) => check.key === "reply_deboost")?.status, "banned");
  assert.equal(deboost.checks.find((check) => check.key === "ghost")?.status, "ok");
});

test("classifyReply separates a visible reply from a folded one", () => {
  assert.equal(classifyReply(threadFixture(false), "20"), "visible");
  assert.equal(classifyReply(threadFixture(true), "20"), "deboosted");
  assert.equal(classifyReply(threadFixture(false), "404"), "missing");
  assert.equal(classifyReply({ errors: [{ message: "bad" }] }, "20"), "error");
});

test("visibility check waits 60 seconds per sender", () => {
  const senderId = `vis-${Date.now()}`;
  const start = 1_700_000_000_000;
  assert.equal(visibilityCooldownSec(senderId, start), 0);
  rememberVisibilityCheck(senderId, start);
  assert.equal(visibilityCooldownSec(senderId, start + 10_000), 50);
  assert.equal(visibilityCooldownSec(senderId, start + 60_000), 0);
});

function tweetEntry(id: string, userId: string, parentId?: string) {
  return {
    entryId: `tweet-${id}`,
    content: {
      itemContent: {
        tweet_results: {
          result: {
            __typename: "Tweet",
            rest_id: id,
            legacy: {
              id_str: id,
              full_text: "x",
              user_id_str: userId,
              ...(parentId ? { in_reply_to_status_id_str: parentId } : {}),
            },
          },
        },
      },
    },
  };
}

function threadFixture(folded: boolean) {
  const tweet = {
    entryId: "tweet-20",
    content: {
      itemContent: {
        tweet_results: {
          result: { __typename: "Tweet", rest_id: "20", legacy: { id_str: "20", full_text: "balas" } },
        },
      },
    },
  };
  const entries = folded
    ? [{ entryId: "cursor-1", content: { entryType: "TimelineTimelineCursor", cursorType: "ShowMore" } }, tweet]
    : [tweet];
  return {
    data: {
      threaded_conversation_with_injections_v2: {
        instructions: [{ type: "TimelineAddEntries", entries }],
      },
    },
  };
}

test("parseOfficialTimelineTweets separates original tweets and replies from X API v2 payload", () => {
  const payload = {
    data: [
      { id: "1001", text: "Tweet asli pertama" },
      { id: "1002", text: "Balasan ke orang", referenced_tweets: [{ type: "replied_to", id: "9001" }] },
      { id: "1003", text: "Quote tweet asli", referenced_tweets: [{ type: "quoted", id: "9002" }] },
    ],
  };
  const parsed = parseOfficialTimelineTweets(payload);
  assert.ok(parsed);
  assert.deepEqual(parsed.originals, ["1001", "1003"]);
  assert.deepEqual(parsed.replies, [{ id: "1002", parentId: "9001" }]);
});
