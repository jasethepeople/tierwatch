CREATE TABLE `tw_candidates` (
	`id` int AUTO_INCREMENT NOT NULL,
	`urlHash` varchar(64) NOT NULL,
	`name` varchar(240) NOT NULL,
	`category` varchar(48) NOT NULL DEFAULT 'unclassified',
	`candidateUrl` text NOT NULL,
	`sourceName` varchar(96) NOT NULL,
	`sourceUrl` text NOT NULL,
	`summary` text,
	`freeTierEvidence` text,
	`reviewStatus` varchar(24) NOT NULL DEFAULT 'new',
	`firstSeenAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `tw_candidates_id` PRIMARY KEY(`id`),
	CONSTRAINT `tw_candidates_urlHash_unique` UNIQUE(`urlHash`)
);
--> statement-breakpoint
CREATE TABLE `tw_changes` (
	`id` int AUTO_INCREMENT NOT NULL,
	`runId` int NOT NULL,
	`providerId` int NOT NULL,
	`signalCode` varchar(48) NOT NULL,
	`points` int NOT NULL DEFAULT 0,
	`beforeValue` text,
	`afterValue` text,
	`evidenceUrl` text,
	`evidenceExcerpt` text,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `tw_changes_id` PRIMARY KEY(`id`),
	CONSTRAINT `tw_changes_run_provider_signal_uq` UNIQUE(`runId`,`providerId`,`signalCode`)
);
--> statement-breakpoint
CREATE TABLE `tw_providers` (
	`id` int AUTO_INCREMENT NOT NULL,
	`slug` varchar(96) NOT NULL,
	`name` varchar(160) NOT NULL,
	`category` varchar(48) NOT NULL,
	`status` varchar(40) NOT NULL DEFAULT 'UNCERTAIN',
	`websiteUrl` text,
	`pricingUrl` text,
	`limitsUrl` text,
	`termsUrl` text,
	`changelogUrl` text,
	`tagsJson` text NOT NULL,
	`freeTierEvidence` text,
	`quotaSummary` text,
	`resetExpiryNote` text,
	`pivotRiskScore` int NOT NULL DEFAULT 0,
	`lastCheckedAt` timestamp,
	`isWatched` int NOT NULL DEFAULT 1,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `tw_providers_id` PRIMARY KEY(`id`),
	CONSTRAINT `tw_providers_slug_unique` UNIQUE(`slug`)
);
--> statement-breakpoint
CREATE TABLE `tw_runs` (
	`id` int AUTO_INCREMENT NOT NULL,
	`runKey` varchar(128) NOT NULL,
	`mode` varchar(24) NOT NULL,
	`localDate` varchar(10),
	`status` varchar(24) NOT NULL DEFAULT 'running',
	`startedAt` timestamp NOT NULL DEFAULT (now()),
	`finishedAt` timestamp,
	`providersChecked` int NOT NULL DEFAULT 0,
	`changesFound` int NOT NULL DEFAULT 0,
	`candidatesFound` int NOT NULL DEFAULT 0,
	`warningsFound` int NOT NULL DEFAULT 0,
	`reportMarkdown` text,
	`errorSummary` text,
	CONSTRAINT `tw_runs_id` PRIMARY KEY(`id`),
	CONSTRAINT `tw_runs_runKey_unique` UNIQUE(`runKey`)
);
--> statement-breakpoint
CREATE TABLE `tw_snapshots` (
	`id` int AUTO_INCREMENT NOT NULL,
	`runId` int NOT NULL,
	`providerId` int NOT NULL,
	`sourceKey` varchar(48) NOT NULL,
	`sourceUrl` text NOT NULL,
	`responseStatus` int,
	`contentHash` varchar(64),
	`retrievedAt` timestamp NOT NULL DEFAULT (now()),
	`rawExtract` text,
	`normalizedStatus` varchar(40),
	`freeTierSummary` text,
	`quotaFactsJson` text,
	`resetExpiryNote` text,
	`fetchWarning` text,
	CONSTRAINT `tw_snapshots_id` PRIMARY KEY(`id`),
	CONSTRAINT `tw_snapshots_run_provider_source_uq` UNIQUE(`runId`,`providerId`,`sourceKey`)
);
--> statement-breakpoint
CREATE TABLE `tw_warnings` (
	`id` int AUTO_INCREMENT NOT NULL,
	`runId` int NOT NULL,
	`providerId` int,
	`sourceName` varchar(160) NOT NULL,
	`sourceUrl` text,
	`warningCode` varchar(48) NOT NULL,
	`detail` text NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `tw_warnings_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `tw_changes` ADD CONSTRAINT `tw_changes_runId_tw_runs_id_fk` FOREIGN KEY (`runId`) REFERENCES `tw_runs`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `tw_changes` ADD CONSTRAINT `tw_changes_providerId_tw_providers_id_fk` FOREIGN KEY (`providerId`) REFERENCES `tw_providers`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `tw_snapshots` ADD CONSTRAINT `tw_snapshots_runId_tw_runs_id_fk` FOREIGN KEY (`runId`) REFERENCES `tw_runs`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `tw_snapshots` ADD CONSTRAINT `tw_snapshots_providerId_tw_providers_id_fk` FOREIGN KEY (`providerId`) REFERENCES `tw_providers`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `tw_warnings` ADD CONSTRAINT `tw_warnings_runId_tw_runs_id_fk` FOREIGN KEY (`runId`) REFERENCES `tw_runs`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `tw_warnings` ADD CONSTRAINT `tw_warnings_providerId_tw_providers_id_fk` FOREIGN KEY (`providerId`) REFERENCES `tw_providers`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `tw_candidates_status_idx` ON `tw_candidates` (`reviewStatus`);--> statement-breakpoint
CREATE INDEX `tw_candidates_firstseen_idx` ON `tw_candidates` (`firstSeenAt`);--> statement-breakpoint
CREATE INDEX `tw_changes_provider_time_idx` ON `tw_changes` (`providerId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `tw_changes_run_idx` ON `tw_changes` (`runId`);--> statement-breakpoint
CREATE INDEX `tw_providers_category_idx` ON `tw_providers` (`category`);--> statement-breakpoint
CREATE INDEX `tw_providers_status_idx` ON `tw_providers` (`status`);--> statement-breakpoint
CREATE INDEX `tw_runs_started_idx` ON `tw_runs` (`startedAt`);--> statement-breakpoint
CREATE INDEX `tw_runs_localdate_idx` ON `tw_runs` (`localDate`);--> statement-breakpoint
CREATE INDEX `tw_snapshots_provider_time_idx` ON `tw_snapshots` (`providerId`,`retrievedAt`);--> statement-breakpoint
CREATE INDEX `tw_warnings_run_idx` ON `tw_warnings` (`runId`);--> statement-breakpoint
CREATE INDEX `tw_warnings_created_idx` ON `tw_warnings` (`createdAt`);