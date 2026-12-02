//! Reactions on an issue or pull request and its comments, as GitHub shows under each:
//! 👍 3, 🚀 1, which of them are the account's own, and who gave them. Read for the
//! whole conversation at once, and given or taken back one at a time, through GitHub's
//! GraphQL API: its REST API counts them, but doesn't say which are yours.

use crate::github::{api, blocking, token, Method};
use crate::issues::plain;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

// What's read of each kind of reaction a post has: how many, whether one's yours, and
// the first few who gave it, for saying who.
const GROUP: &str = "fragment Group on ReactionGroup {
  content
  viewerHasReacted
  reactors(first: 3) { totalCount nodes { ... on Actor { login } } }
}";

// The post's own and its comments', a hundred comments at a time: an issue's or a pull
// request's alike.
const THREAD: &str = "query($owner: String!, $repo: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    issueOrPullRequest(number: $number) {
      ... on Issue { reactionGroups { ...Group } comments(first: 100, after: $after) { ...Comments } }
      ... on PullRequest { reactionGroups { ...Group } comments(first: 100, after: $after) { ...Comments } }
    }
  }
}
fragment Comments on IssueCommentConnection {
  nodes { fullDatabaseId reactionGroups { ...Group } }
  pageInfo { hasNextPage endCursor }
}";

#[derive(Deserialize)]
struct Reply<T> {
    data: Option<T>,
    #[serde(default)]
    errors: Vec<ReplyError>,
}

#[derive(Deserialize)]
struct ReplyError {
    message: String,
}

#[derive(Deserialize)]
struct ThreadData {
    repository: Option<Repository>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Repository {
    issue_or_pull_request: Option<Post>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Post {
    reaction_groups: Option<Vec<Group>>,
    comments: Comments,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Comments {
    nodes: Vec<CommentNode>,
    page_info: PageInfo,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CommentNode {
    /// The comment's id, as the REST API has it, as text: GraphQL's `databaseId` is a
    /// 32-bit number, which comments' ids are already past.
    full_database_id: Option<String>,
    reaction_groups: Option<Vec<Group>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PageInfo {
    has_next_page: bool,
    end_cursor: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Group {
    content: String,
    viewer_has_reacted: bool,
    reactors: Reactors,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Reactors {
    total_count: u64,
    nodes: Vec<Reactor>,
}

#[derive(Deserialize)]
struct Reactor {
    login: Option<String>,
}

/// One kind of reaction a post has: its content, as GraphQL names it ("THUMBS_UP",
/// "ROCKET"…), how many gave it, whether you did, and the first few who did.
#[derive(Serialize, Debug, PartialEq)]
pub struct Reaction {
    content: String,
    count: u64,
    mine: bool,
    who: Vec<String>,
}

/// The reactions on a post and its comments, the comments' by their ids.
#[derive(Serialize, Debug, Default)]
pub struct ThreadReactions {
    post: Vec<Reaction>,
    comments: HashMap<u64, Vec<Reaction>>,
}

/// The kinds a post has, leaving out those no one's given, as GitHub lists all eight.
fn reactions(groups: Option<Vec<Group>>) -> Vec<Reaction> {
    groups
        .unwrap_or_default()
        .into_iter()
        .filter(|group| group.reactors.total_count > 0)
        .map(|group| Reaction {
            content: group.content,
            count: group.reactors.total_count,
            mine: group.viewer_has_reacted,
            who: group.reactors.nodes.into_iter().filter_map(|reactor| reactor.login).collect(),
        })
        .collect()
}

/// Asks GitHub's GraphQL API `query`, with `variables`, for its data, or what it said
/// was wrong.
fn graphql<T: serde::de::DeserializeOwned>(token: &str, query: String, variables: serde_json::Value) -> Result<T, String> {
    let fields = serde_json::json!({ "query": query, "variables": variables });
    let reply: Reply<T> = api(token, Method::Post(fields), "/graphql").map_err(plain)?;
    if let Some(error) = reply.errors.first() {
        return Err(plain(format!("GitHub said: {}", error.message)));
    }
    reply.data.ok_or_else(|| "GitHub didn't answer.".to_string())
}

// The most pages of comments read, as github_issue reads.
const PAGES: usize = 30;

/// The reactions on issue or pull request `number` and each of its comments.
#[tauri::command]
pub async fn github_reactions(owner: String, repo: String, number: u64) -> Result<ThreadReactions, String> {
    let token = token()?;
    blocking(move || {
        let mut thread = ThreadReactions::default();
        let mut after: Option<String> = None;
        for page in 0..PAGES {
            let variables = serde_json::json!({ "owner": owner, "repo": repo, "number": number, "after": after });
            let data: ThreadData = graphql(&token, format!("{THREAD}\n{GROUP}"), variables)?;
            let post = data
                .repository
                .and_then(|r| r.issue_or_pull_request)
                .ok_or_else(|| "GitHub couldn't find it.".to_string())?;
            if page == 0 {
                thread.post = reactions(post.reaction_groups);
            }
            for comment in post.comments.nodes {
                if let Some(id) = comment.full_database_id.and_then(|id| id.parse().ok()) {
                    thread.comments.insert(id, reactions(comment.reaction_groups));
                }
            }
            if !post.comments.page_info.has_next_page {
                break;
            }
            after = post.comments.page_info.end_cursor;
        }
        Ok(thread)
    })
    .await
}

#[derive(Deserialize)]
struct Changed {
    #[serde(alias = "addReaction", alias = "removeReaction")]
    changed: SubjectOf,
}

#[derive(Deserialize)]
struct SubjectOf {
    subject: Subject,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Subject {
    reaction_groups: Option<Vec<Group>>,
}

/// Gives the reaction `content` ("THUMBS_UP"…) to the issue, pull request or comment
/// with GraphQL id `subject`, or with `add` false, takes yours back: resolving to its
/// reactions as they are after.
#[tauri::command]
pub async fn github_react(subject: String, content: String, add: bool) -> Result<Vec<Reaction>, String> {
    let token = token()?;
    let mutation = if add { "addReaction" } else { "removeReaction" };
    let query = format!(
        "mutation($id: ID!, $content: ReactionContent!) {{
          {mutation}(input: {{ subjectId: $id, content: $content }}) {{ subject {{ reactionGroups {{ ...Group }} }} }}
        }}
        {GROUP}"
    );
    blocking(move || {
        let data: Changed = graphql(&token, query, serde_json::json!({ "id": subject, "content": content }))?;
        Ok(reactions(data.changed.subject.reaction_groups))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn group(content: &str, count: u64, mine: bool, who: &[&str]) -> Group {
        let nodes = who.iter().map(|login| Reactor { login: Some(login.to_string()) }).collect();
        Group { content: content.into(), viewer_has_reacted: mine, reactors: Reactors { total_count: count, nodes } }
    }

    #[test]
    fn only_the_reactions_someone_gave_are_kept_with_whether_one_is_yours_and_who_gave_them() {
        let kept = reactions(Some(vec![group("THUMBS_UP", 5, true, &["ada", "grace", "linus"]), group("HEART", 0, false, &[])]));
        assert_eq!(
            kept,
            vec![Reaction { content: "THUMBS_UP".into(), count: 5, mine: true, who: vec!["ada".into(), "grace".into(), "linus".into()] }]
        );
        assert_eq!(reactions(None), vec![]);
    }

    #[test]
    fn a_change_is_read_as_given_or_taken_back() {
        for mutation in ["addReaction", "removeReaction"] {
            let reply = format!(
                r#"{{ "data": {{ "{mutation}": {{ "subject": {{ "reactionGroups": [
                    {{ "content": "ROCKET", "viewerHasReacted": true, "reactors": {{ "totalCount": 1, "nodes": [{{ "login": "ada" }}] }} }}
                ] }} }} }} }}"#
            );
            let reply: Reply<Changed> = serde_json::from_str(&reply).unwrap();
            let kept = reactions(reply.data.unwrap().changed.subject.reaction_groups);
            assert_eq!(kept[0].content, "ROCKET");
            assert!(kept[0].mine);
        }
    }

    #[test]
    fn a_thread_s_reply_is_read_with_its_comments_and_where_the_next_page_starts() {
        let reply = r#"{ "data": { "repository": { "issueOrPullRequest": {
            "reactionGroups": [],
            "comments": {
                "nodes": [{ "fullDatabaseId": "7328410447", "reactionGroups": [
                    { "content": "EYES", "viewerHasReacted": false, "reactors": { "totalCount": 2, "nodes": [{ "login": "ada" }, {}] } }
                ] }],
                "pageInfo": { "hasNextPage": true, "endCursor": "abc" }
            }
        } } } }"#;
        let reply: Reply<ThreadData> = serde_json::from_str(reply).unwrap();
        let post = reply.data.unwrap().repository.unwrap().issue_or_pull_request.unwrap();
        assert_eq!(post.comments.page_info.end_cursor.as_deref(), Some("abc"));
        let comment = post.comments.nodes.into_iter().next().unwrap();
        assert_eq!(comment.full_database_id.as_deref(), Some("7328410447"));
        // A reactor without a login, as a deleted account, isn't named.
        assert_eq!(reactions(comment.reaction_groups)[0].who, vec!["ada".to_string()]);
    }
}
